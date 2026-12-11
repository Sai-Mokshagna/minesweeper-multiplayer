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
  if (!obj || typeof obj !== "object") {
    return structuredClone(DEFAULT_DB);
  }
  const rec = obj as Partial<SocialDatabase>;
  return {
    profiles: rec.profiles ?? {},
    friends: rec.friends ?? {},
    incomingRequests: rec.incomingRequests ?? {},
    outgoingRequests: rec.outgoingRequests ?? {},
    invites: rec.invites ?? {},
  };
}

async function readDb(): Promise<SocialDatabase> {
  if (!isRedisConfigured) {
    return getMemoryDb();
  }
  try {
    const res = await fetch(`${REDIS_URL}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${REDIS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["GET", REDIS_KEY]),
      cache: "no-store",
    });
    if (!res.ok) return getMemoryDb();
    const data = (await res.json()) as { result?: unknown };
    if (!data.result) return structuredClone(DEFAULT_DB);
    return normalizeDb(data.result);
  } catch {
    return getMemoryDb();
  }
}

async function writeDb(db: SocialDatabase): Promise<void> {
  if (!isRedisConfigured) {
    globalThis.__msmpSocialDb = db;
    return;
  }
  try {
    await fetch(`${REDIS_URL}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${REDIS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(["SET", REDIS_KEY, JSON.stringify(db)]),
    });
  } catch {
    globalThis.__msmpSocialDb = db;
  }
}

function makeFriendCode(email: string): string {
  let hash = 0;
  for (let i = 0; i < email.length; i++) {
    hash = (hash * 31 + email.charCodeAt(i)) >>> 0;
  }
  const num = (hash % 9000) + 1000;
  const prefix = email
    .replace(/[^a-zA-Z]/g, "")
    .slice(0, 2)
    .toUpperCase()
    .padEnd(2, "M");
  return `${prefix}-${num}`;
}

export async function upsertUserAndGetSocialState(user: {
  email: string;
  name: string;
  image?: string;
  room?: RoomPresence | null;
}) {
  const email = user.email.toLowerCase().trim();
  const db = await readDb();
  const now = Date.now();

  const existing = db.profiles[email];
  db.profiles[email] = {
    email,
    name: user.name || existing?.name || email.split("@")[0],
    image: user.image ?? existing?.image,
    friendCode: existing?.friendCode || makeFriendCode(email),
    lastSeen: now,
    currentRoom: user.room !== undefined ? user.room : (existing?.currentRoom ?? null),
  };

  // Prune expired invites (>10 mins)
  const myInvites = (db.invites[email] || []).filter(
    (inv) => now - inv.createdAt < 10 * 60 * 1000
  );
  db.invites[email] = myInvites;

  await writeDb(db);

  const friendEmails = db.friends[email] || [];
  const friends = friendEmails
    .map((fe) => db.profiles[fe])
    .filter(Boolean)
    .map((p) => ({
      ...p,
      online: now - p.lastSeen < 45_000,
    }));

  const incomingRequests = (db.incomingRequests[email] || [])
    .map((re) => db.profiles[re])
    .filter(Boolean);

  const outgoingRequests = (db.outgoingRequests[email] || [])
    .map((te) => db.profiles[te])
    .filter(Boolean);

  return {
    profile: db.profiles[email],
    friends,
    incomingRequests,
    outgoingRequests,
    invites: myInvites,
    storageMode: isRedisConfigured ? "redis" : "memory",
  };
}

export async function addFriendByTarget(
  fromEmailRaw: string,
  targetRaw: string
): Promise<{ ok: boolean; message: string }> {
  const fromEmail = fromEmailRaw.toLowerCase().trim();
  const target = targetRaw.trim();
  if (!target) return { ok: false, message: "Enter an email or friend code." };

  const db = await readDb();
  const targetLower = target.toLowerCase();
  const targetUpper = target.toUpperCase();

  let targetProfile = db.profiles[targetLower];
  if (!targetProfile) {
    targetProfile = Object.values(db.profiles).find(
      (p) => p.friendCode.toUpperCase() === targetUpper
    )!;
  }

  if (!targetProfile) {
    return {
      ok: false,
      message: "Player not found yet. Ask them to sign in once first!",
    };
  }

  const toEmail = targetProfile.email;
  if (toEmail === fromEmail) {
    return { ok: false, message: "You cannot add yourself as a friend." };
  }

  const myFriends = new Set(db.friends[fromEmail] || []);
  if (myFriends.has(toEmail)) {
    return { ok: false, message: `${targetProfile.name} is already your friend.` };
  }

  // If they already sent us a request, auto-accept!
  const myIncoming = new Set(db.incomingRequests[fromEmail] || []);
  if (myIncoming.has(toEmail)) {
    return acceptFriendRequest(fromEmail, toEmail);
  }

  db.incomingRequests[toEmail] = Array.from(
    new Set([...(db.incomingRequests[toEmail] || []), fromEmail])
  );
  db.outgoingRequests[fromEmail] = Array.from(
    new Set([...(db.outgoingRequests[fromEmail] || []), toEmail])
  );

  await writeDb(db);
  return { ok: true, message: `Friend request sent to ${targetProfile.name}!` };
}

export async function acceptFriendRequest(
  myEmailRaw: string,
  fromEmailRaw: string
): Promise<{ ok: boolean; message: string }> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  const fromEmail = fromEmailRaw.toLowerCase().trim();
  const db = await readDb();

  db.incomingRequests[myEmail] = (db.incomingRequests[myEmail] || []).filter(
    (e) => e !== fromEmail
  );
  db.outgoingRequests[fromEmail] = (db.outgoingRequests[fromEmail] || []).filter(
    (e) => e !== myEmail
  );

  db.friends[myEmail] = Array.from(
    new Set([...(db.friends[myEmail] || []), fromEmail])
  );
  db.friends[fromEmail] = Array.from(
    new Set([...(db.friends[fromEmail] || []), myEmail])
  );

  await writeDb(db);
  return { ok: true, message: "Friend added!" };
}

export async function declineFriendRequest(
  myEmailRaw: string,
  fromEmailRaw: string
): Promise<void> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  const fromEmail = fromEmailRaw.toLowerCase().trim();
  const db = await readDb();

  db.incomingRequests[myEmail] = (db.incomingRequests[myEmail] || []).filter(
    (e) => e !== fromEmail
  );
  db.outgoingRequests[fromEmail] = (db.outgoingRequests[fromEmail] || []).filter(
    (e) => e !== myEmail
  );
  await writeDb(db);
}

export async function removeFriend(
  myEmailRaw: string,
  friendEmailRaw: string
): Promise<void> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  const friendEmail = friendEmailRaw.toLowerCase().trim();
  const db = await readDb();

  db.friends[myEmail] = (db.friends[myEmail] || []).filter(
    (e) => e !== friendEmail
  );
  db.friends[friendEmail] = (db.friends[friendEmail] || []).filter(
    (e) => e !== myEmail
  );
  await writeDb(db);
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
  const toEmail = params.toEmail.toLowerCase().trim();
  const db = await readDb();
  const now = Date.now();

  const invite: RoomInvite = {
    id: `inv-${Math.random().toString(36).slice(2, 9)}`,
    fromEmail: params.fromEmail.toLowerCase().trim(),
    fromName: params.fromName,
    fromImage: params.fromImage,
    toEmail,
    roomCode: params.roomCode,
    difficulty: params.difficulty,
    mode: params.mode,
    createdAt: now,
  };

  const existing = (db.invites[toEmail] || []).filter(
    (i) => i.roomCode !== params.roomCode || i.fromEmail !== invite.fromEmail
  );
  db.invites[toEmail] = [invite, ...existing].slice(0, 10);

  await writeDb(db);
  return { ok: true, message: "Room invite sent!" };
}

export async function dismissInvite(
  myEmailRaw: string,
  inviteId: string
): Promise<void> {
  const myEmail = myEmailRaw.toLowerCase().trim();
  const db = await readDb();
  db.invites[myEmail] = (db.invites[myEmail] || []).filter(
    (i) => i.id !== inviteId
  );
  await writeDb(db);
}
