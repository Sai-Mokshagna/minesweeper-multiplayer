import { NextResponse } from "next/server";
import { auth, isGoogleOAuthConfigured } from "@/auth";
import {
  acceptFriendRequest,
  addFriendByTarget,
  declineFriendRequest,
  dismissInvite,
  removeFriend,
  sendRoomInvite,
  upsertUserAndGetSocialState,
  type RoomPresence,
} from "@/lib/socialStore";
import type { DifficultyKey } from "@/lib/minesweeper";
import type { MultiplayerMode } from "@/lib/multiplayer";

const SCOPED_GUEST_RE = /^guest:[a-z0-9._-]+@local\.guest$/;
const VALID_DIFFICULTIES = new Set<DifficultyKey>([
  "easy",
  "intermediate",
  "expert",
]);
const VALID_MODES = new Set<MultiplayerMode>(["race", "coop"]);

function sanitizeGuestEmail(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (SCOPED_GUEST_RE.test(trimmed)) {
    return trimmed;
  }
  const localPart = trimmed.split("@")[0] || "";
  const handle = localPart.replace(/[^a-z0-9._-]/g, "").slice(0, 40);
  if (!handle) return null;
  return `guest:${handle}@local.guest`;
}

function asNonEmptyString(val: unknown, maxLen = 200): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

function parseRoomPresence(raw: unknown): RoomPresence | null | "invalid" {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return "invalid";
  const rec = raw as Record<string, unknown>;
  const roomCode = asNonEmptyString(rec.roomCode, 32);
  if (
    !roomCode ||
    typeof rec.difficulty !== "string" ||
    !VALID_DIFFICULTIES.has(rec.difficulty as DifficultyKey) ||
    typeof rec.mode !== "string" ||
    !VALID_MODES.has(rec.mode as MultiplayerMode) ||
    typeof rec.playerCount !== "number" ||
    !Number.isFinite(rec.playerCount) ||
    rec.playerCount < 0
  ) {
    return "invalid";
  }
  return {
    roomCode,
    difficulty: rec.difficulty as DifficultyKey,
    mode: rec.mode as MultiplayerMode,
    playerCount: rec.playerCount,
  };
}

async function resolveCurrentUser(req: Request): Promise<{
  email: string;
  name: string;
  image?: string;
} | null> {
  const session = await auth();
  if (session?.user?.email) {
    return {
      email: session.user.email,
      name: session.user.name || session.user.email.split("@")[0],
      image: session.user.image ?? undefined,
    };
  }
  const rawGuestEmail = req.headers.get("x-guest-email");
  if (rawGuestEmail) {
    const scopedEmail = sanitizeGuestEmail(rawGuestEmail);
    if (!scopedEmail) return null;
    const rawGuestName = req.headers.get("x-guest-name")?.trim().slice(0, 60);
    const fallbackName = scopedEmail
      .replace(/^guest:/, "")
      .replace(/@local\.guest$/, "");
    return {
      email: scopedEmail,
      name: rawGuestName || fallbackName,
    };
  }
  return null;
}

export async function GET(req: Request) {
  const user = await resolveCurrentUser(req);
  if (!user) {
    return NextResponse.json({
      signedIn: false,
      googleConfigured: isGoogleOAuthConfigured,
    });
  }

  const state = await upsertUserAndGetSocialState(user);
  return NextResponse.json({
    signedIn: true,
    googleConfigured: isGoogleOAuthConfigured,
    ...state,
  });
}

export async function POST(req: Request) {
  const user = await resolveCurrentUser(req);
  if (!user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const action = asNonEmptyString(body.action, 64);
  if (!action) {
    return NextResponse.json({ error: "Missing action" }, { status: 400 });
  }

  switch (action) {
    case "update_presence": {
      const room = parseRoomPresence(body.room);
      if (room === "invalid") {
        return NextResponse.json(
          { ok: false, error: "Invalid room presence." },
          { status: 400 }
        );
      }
      const state = await upsertUserAndGetSocialState({
        ...user,
        room,
      });
      return NextResponse.json({ ok: true, ...state });
    }
    case "add_friend": {
      const target = asNonEmptyString(body.target, 200);
      if (!target) {
        return NextResponse.json(
          { ok: false, error: "Missing target.", message: "Enter an email or friend code." },
          { status: 400 }
        );
      }
      const res = await addFriendByTarget(user.email, target);
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json(
        { ...res, ...state },
        { status: res.ok ? 200 : 400 }
      );
    }
    case "accept_friend": {
      const fromEmail = asNonEmptyString(body.fromEmail, 200);
      if (!fromEmail) {
        return NextResponse.json(
          { ok: false, error: "Missing fromEmail.", message: "Missing requester email." },
          { status: 400 }
        );
      }
      const res = await acceptFriendRequest(user.email, fromEmail);
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json(
        { ...res, ...state },
        { status: res.ok ? 200 : 400 }
      );
    }
    case "decline_friend": {
      const fromEmail = asNonEmptyString(body.fromEmail, 200);
      if (!fromEmail) {
        return NextResponse.json(
          { ok: false, error: "Missing fromEmail." },
          { status: 400 }
        );
      }
      await declineFriendRequest(user.email, fromEmail);
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ok: true, ...state });
    }
    case "remove_friend": {
      const friendEmail = asNonEmptyString(body.friendEmail, 200);
      if (!friendEmail) {
        return NextResponse.json(
          { ok: false, error: "Missing friendEmail." },
          { status: 400 }
        );
      }
      await removeFriend(user.email, friendEmail);
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ok: true, ...state });
    }
    case "invite_friend": {
      const toEmail = asNonEmptyString(body.toEmail, 200);
      const roomCode = asNonEmptyString(body.roomCode, 32);
      if (!toEmail || !roomCode) {
        return NextResponse.json(
          { ok: false, message: "Missing invite target or room code." },
          { status: 400 }
        );
      }
      if (
        body.difficulty !== undefined &&
        (typeof body.difficulty !== "string" ||
          !VALID_DIFFICULTIES.has(body.difficulty as DifficultyKey))
      ) {
        return NextResponse.json(
          { ok: false, error: "Invalid difficulty." },
          { status: 400 }
        );
      }
      if (
        body.mode !== undefined &&
        (typeof body.mode !== "string" ||
          !VALID_MODES.has(body.mode as MultiplayerMode))
      ) {
        return NextResponse.json(
          { ok: false, error: "Invalid mode." },
          { status: 400 }
        );
      }
      const difficulty = (body.difficulty as DifficultyKey | undefined) || "easy";
      const mode = (body.mode as MultiplayerMode | undefined) || "race";
      const res = await sendRoomInvite({
        fromEmail: user.email,
        fromName: user.name,
        fromImage: user.image,
        toEmail,
        roomCode,
        difficulty,
        mode,
      });
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json(
        { ...res, ...state },
        { status: res.ok ? 200 : 400 }
      );
    }
    case "dismiss_invite": {
      const inviteId = asNonEmptyString(body.inviteId, 100);
      if (!inviteId) {
        return NextResponse.json(
          { ok: false, error: "Missing inviteId." },
          { status: 400 }
        );
      }
      await dismissInvite(user.email, inviteId);
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ok: true, ...state });
    }
    default:
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
}
