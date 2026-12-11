import type { DifficultyKey } from "./minesweeper";
import type { MultiplayerMode } from "./multiplayer";

export interface RoomPresence {
  roomCode: string;
  difficulty: DifficultyKey;
  mode: MultiplayerMode;
  playerCount: number;
}

export interface UserProfile {
  email: string;
  name: string;
  image?: string;
  friendCode: string;
  lastSeen: number;
  currentRoom: RoomPresence | null;
}

export interface RoomInvite {
  id: string;
  fromEmail: string;
  fromName: string;
  fromImage?: string;
  toEmail: string;
  roomCode: string;
  difficulty: DifficultyKey;
  mode: MultiplayerMode;
  createdAt: number;
}

interface SocialDatabase {
  profiles: Record<string, UserProfile>;
  friends: Record<string, string[]>; // email -> friend emails
  incomingRequests: Record<string, string[]>; // email -> requester emails
  outgoingRequests: Record<string, string[]>; // email -> target emails
  invites: Record<string, RoomInvite[]>; // toEmail -> invites
}

const DEFAULT_DB: SocialDatabase = {
  profiles: {},
  friends: {},
  incomingRequests: {},
  outgoingRequests: {},
  invites: {},
};

const REDIS_URL =
  process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
const REDIS_TOKEN =
  process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";

export const isRedisConfigured = Boolean(REDIS_URL && REDIS_TOKEN);

const REDIS_KEY = "msmp:social_db:v1";

declare global {
  var __msmpSocialDb: SocialDatabase | undefined;
  var __msmpSocialLock: Promise<void> | undefined;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isSafeKey(key: string): boolean {
  return Boolean(key) && !FORBIDDEN_KEYS.has(key);
}

function getOwn<T>(record: Record<string, T>, key: string): T | undefined {
  if (!isSafeKey(key) || !Object.hasOwn(record, key)) return undefined;
  return record[key];
}

function sanitizeRecord<T>(raw: unknown): Record<string, T> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, T> = {};
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    if (isSafeKey(key)) {
      out[key] = (raw as Record<string, T>)[key];
    }
  }
  return out;
}

function withDbLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = globalThis.__msmpSocialLock ?? Promise.resolve();
  const next = prev.then(fn, fn);
  globalThis.__msmpSocialLock = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function getMemoryDb(): SocialDatabase {
  if (!globalThis.__msmpSocialDb) {
    globalThis.__msmpSocialDb = structuredClone(DEFAULT_DB);
  }
  return globalThis.__msmpSocialDb;
}

function normalizeDb(raw: unknown): SocialDatabase {
  let obj: unknown = raw;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return structuredClone(DEFAULT_DB);
    }
  }
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return structuredClone(DEFAULT_DB);
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return structuredClone(DEFAULT_DB);
  }
  const rec = obj as Partial<SocialDatabase>;
  return {
    profiles: sanitizeRecord<UserProfile>(rec.profiles),
    friends: sanitizeRecord<string[]>(rec.friends),
    incomingRequests: sanitizeRecord<string[]>(rec.incomingRequests),
    outgoingRequests: sanitizeRecord<string[]>(rec.outgoingRequests),
    invites: sanitizeRecord<RoomInvite[]>(rec.invites),
  };
}

async function readDb(): Promise<SocialDatabase> {
  if (!isRedisConfigured) {
    return getMemoryDb();
  }
  const res = await fetch(`${REDIS_URL}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["GET", REDIS_KEY]),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Redis GET failed with status ${res.status}`);
  }
  const data = (await res.json()) as { result?: unknown };
  if (!data.result) return structuredClone(DEFAULT_DB);
  return normalizeDb(data.result);
}

async function writeDb(db: SocialDatabase): Promise<void> {
  if (!isRedisConfigured) {
    globalThis.__msmpSocialDb = db;
    return;
  }
  const res = await fetch(`${REDIS_URL}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(["SET", REDIS_KEY, JSON.stringify(db)]),
  });
  if (!res.ok) {
    throw new Error(`Redis SET failed with status ${res.status}`);
  }
}

function makeFriendCode(
  email: string,
  existingProfiles: Record<string, UserProfile>
): string {
  const usedCodes = new Set(
    Object.values(existingProfiles).map((p) => p.friendCode.toUpperCase())
  );
  const prefix = email
    .replace(/[^a-zA-Z]/g, "")
    .slice(0, 2)
    .toUpperCase()
    .padEnd(2, "M");

  for (let attempt = 0; attempt < 25; attempt++) {
    const input = attempt === 0 ? email : `${email}:${attempt}`;
    let hash = 0;
    for (let i = 0; i < input.length; i++) {
      hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
    }
    const num = (hash % 9000) + 1000;
    const code = `${prefix}-${num}`;
    if (!usedCodes.has(code)) {
      return code;
    }
  }

  // Fallback with random 4-digit suffix if all 25 deterministic attempts collided
  const randomNum = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${randomNum}`;
}

export async function upsertUserAndGetSocialState(user: {
  email: string;
  name: string;
  image?: string;
  room?: RoomPresence | null;
}) {
  const email = user.email.toLowerCase().trim();
  if (!isSafeKey(email)) {
    throw new Error("Invalid user email");
  }

  return withDbLock(async () => {
    const db = await readDb();
    const now = Date.now();

    const existing = getOwn(db.profiles, email);
    db.profiles[email] = {
      email,
      name: user.name || existing?.name || email.split("@")[0],
      image: user.image ?? existing?.image,
      friendCode: existing?.friendCode || makeFriendCode(email, db.profiles),
      lastSeen: now,
      currentRoom:
        user.room !== undefined ? user.room : (existing?.currentRoom ?? null),
    };

    // Prune expired invites (>24 hours)
    const myInvites = (getOwn(db.invites, email) || []).filter(
      (inv) => now - inv.createdAt < 24 * 60 * 60 * 1000
    );
    db.invites[email] = myInvites;

    await writeDb(db);

    const friendEmails = getOwn(db.friends, email) || [];
    const friends = friendEmails
      .map((fe) => getOwn(db.profiles, fe))
      .filter((p): p is UserProfile => Boolean(p))
      .map((p) => ({
        ...p,
        online: now - p.lastSeen < 45_000,
      }));

    const incomingRequests = (getOwn(db.incomingRequests, email) || [])
      .map((re) => getOwn(db.profiles, re))
      .filter((p): p is UserProfile => Boolean(p));

    const outgoingRequests = (getOwn(db.outgoingRequests, email) || [])
      .map((te) => getOwn(db.profiles, te))
      .filter((p): p is UserProfile => Boolean(p));

    return {
      profile: db.profiles[email],
      friends,
      incomingRequests,
      outgoingRequests,
      invites: myInvites,
      storageMode: isRedisConfigured ? "redis" : "memory",
    };
  });
}

function acceptFriendRequestOnDb(
  db: SocialDatabase,
  myEmail: string,
  fromEmail: string
): { ok: boolean; message: string; error?: string } {
  const incoming = getOwn(db.incomingRequests, myEmail) || [];
  if (!incoming.includes(fromEmail)) {
    const error = "No pending friend request from this user.";
    return { ok: false, error, message: error };
  }

  db.incomingRequests[myEmail] = incoming.filter((e) => e !== fromEmail);
  db.outgoingRequests[fromEmail] = (
    getOwn(db.outgoingRequests, fromEmail) || []
  ).filter((e) => e !== myEmail);

  db.friends[myEmail] = Array.from(
    new Set([...(getOwn(db.friends, myEmail) || []), fromEmail])
  );
  db.friends[fromEmail] = Array.from(
    new Set([...(getOwn(db.friends, fromEmail) || []), myEmail])
  );

  return { ok: true, message: "Friend added!" };
}

export async function addFriendByTarget(
  fromEmailRaw: string,
  targetRaw: string
): Promise<{ ok: boolean; message: string; error?: string }> {
  const fromEmail = fromEmailRaw.toLowerCase().trim();
  const target = targetRaw.trim();
  if (!isSafeKey(fromEmail)) {
    return { ok: false, message: "Invalid user." };
  }
  if (!target) return { ok: false, message: "Enter an email or friend code." };

  return withDbLock(async () => {
    const db = await readDb();
    const targetLower = target.toLowerCase();
    const targetUpper = target.toUpperCase();

    let targetProfile = getOwn(db.profiles, targetLower);
    if (!targetProfile) {
      targetProfile = Object.values(db.profiles).find(
        (p) => p.friendCode.toUpperCase() === targetUpper
      );
    }

    if (!targetProfile || !isSafeKey(targetProfile.email)) {
      return {
        ok: false,
        message: "Player not found yet. Ask them to sign in once first!",
      };
    }

    const toEmail = targetProfile.email;
    if (toEmail === fromEmail) {
      return { ok: false, message: "You cannot add yourself as a friend." };
    }

    const myFriends = new Set(getOwn(db.friends, fromEmail) || []);
    if (myFriends.has(toEmail)) {
      return {
        ok: false,
        message: `${targetProfile.name} is already your friend.`,
      };
    }

    // If they already sent us a request, auto-accept!
    const myIncoming = new Set(getOwn(db.incomingRequests, fromEmail) || []);
    if (myIncoming.has(toEmail)) {
      const res = acceptFriendRequestOnDb(db, fromEmail, toEmail);
      if (res.ok) {
        await writeDb(db);
      }
      return res;
    }

    db.incomingRequests[toEmail] = Array.from(
      new Set([...(getOwn(db.incomingRequests, toEmail) || []), fromEmail])
    );
    db.outgoingRequests[fromEmail] = Array.from(
      new Set([...(getOwn(db.outgoingRequests, fromEmail) || []), toEmail])
    );

    await writeDb(db);
    return { ok: true, message: `Friend request sent to ${targetProfile.name}!` };
  });
}

export async function acceptFriendRequest(
  myEmailRaw: string,
  fromEmailRaw: string
): Promise<{ ok: boolean; message: string; error?: string }> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  const fromEmail = fromEmailRaw.toLowerCase().trim();
  if (!isSafeKey(myEmail) || !isSafeKey(fromEmail)) {
    const error = "No pending friend request from this user.";
    return { ok: false, error, message: error };
  }

  return withDbLock(async () => {
    const db = await readDb();
    const res = acceptFriendRequestOnDb(db, myEmail, fromEmail);
    if (!res.ok) {
      return res;
    }
    await writeDb(db);
    return res;
  });
}

export async function declineFriendRequest(
  myEmailRaw: string,
  fromEmailRaw: string
): Promise<void> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  const fromEmail = fromEmailRaw.toLowerCase().trim();
  if (!isSafeKey(myEmail) || !isSafeKey(fromEmail)) return;

  await withDbLock(async () => {
    const db = await readDb();
    db.incomingRequests[myEmail] = (
      getOwn(db.incomingRequests, myEmail) || []
    ).filter((e) => e !== fromEmail);
    db.outgoingRequests[fromEmail] = (
      getOwn(db.outgoingRequests, fromEmail) || []
    ).filter((e) => e !== myEmail);
    await writeDb(db);
  });
}

export async function removeFriend(
  myEmailRaw: string,
  friendEmailRaw: string
): Promise<void> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  const friendEmail = friendEmailRaw.toLowerCase().trim();
  if (!isSafeKey(myEmail) || !isSafeKey(friendEmail)) return;

  await withDbLock(async () => {
    const db = await readDb();
    db.friends[myEmail] = (getOwn(db.friends, myEmail) || []).filter(
      (e) => e !== friendEmail
    );
    db.friends[friendEmail] = (getOwn(db.friends, friendEmail) || []).filter(
      (e) => e !== myEmail
    );
    await writeDb(db);
  });
}

export async function sendRoomInvite(params: {
  fromEmail: string;
  fromName: string;
  fromImage?: string;
  toEmail: string;
  roomCode: string;
  difficulty: DifficultyKey;
  mode: MultiplayerMode;
}): Promise<{ ok: boolean; message: string }> {
  const fromEmail = params.fromEmail.toLowerCase().trim();
  const toEmail = params.toEmail.toLowerCase().trim();
  if (!isSafeKey(fromEmail) || !isSafeKey(toEmail)) {
    return { ok: false, message: "Invalid user." };
  }

  return withDbLock(async () => {
    const db = await readDb();
    const myFriends = getOwn(db.friends, fromEmail) || [];
    if (!myFriends.includes(toEmail)) {
      return { ok: false, message: "You can only invite friends." };
    }

    const now = Date.now();
    const invite: RoomInvite = {
      id: `inv-${Math.random().toString(36).slice(2, 9)}`,
      fromEmail,
      fromName: params.fromName,
      fromImage: params.fromImage,
      toEmail,
      roomCode: params.roomCode,
      difficulty: params.difficulty,
      mode: params.mode,
      createdAt: now,
    };

    const maxAgeMs = 24 * 60 * 60 * 1000;
    const existing = (getOwn(db.invites, toEmail) || []).filter(
      (i) =>
        now - i.createdAt < maxAgeMs &&
        (i.roomCode !== params.roomCode || i.fromEmail !== invite.fromEmail)
    );
    db.invites[toEmail] = [invite, ...existing].slice(0, 20);

    await writeDb(db);
    return { ok: true, message: "Room invite sent!" };
  });
}

export async function dismissInvite(
  myEmailRaw: string,
  inviteId: string
): Promise<void> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  if (!isSafeKey(myEmail) || !inviteId) return;

  await withDbLock(async () => {
    const db = await readDb();
    db.invites[myEmail] = (getOwn(db.invites, myEmail) || []).filter(
      (i) => i.id !== inviteId
    );
    await writeDb(db);
  });
}
