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
  const guestEmail = req.headers.get("x-guest-email")?.trim();
  const guestName = req.headers.get("x-guest-name")?.trim();
  if (guestEmail) {
    return {
      email: guestEmail,
      name: guestName || guestEmail.split("@")[0],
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

  const body = (await req.json()) as {
    action: string;
    target?: string;
    fromEmail?: string;
    friendEmail?: string;
    toEmail?: string;
    roomCode?: string;
    difficulty?: DifficultyKey;
    mode?: MultiplayerMode;
    inviteId?: string;
    room?: RoomPresence | null;
  };

  switch (body.action) {
    case "update_presence": {
      const state = await upsertUserAndGetSocialState({
        ...user,
        room: body.room ?? null,
      });
      return NextResponse.json({ ok: true, ...state });
    }
    case "add_friend": {
      const res = await addFriendByTarget(user.email, body.target || "");
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ...res, ...state });
    }
    case "accept_friend": {
      const res = await acceptFriendRequest(user.email, body.fromEmail || "");
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ...res, ...state });
    }
    case "decline_friend": {
      await declineFriendRequest(user.email, body.fromEmail || "");
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ok: true, ...state });
    }
    case "remove_friend": {
      await removeFriend(user.email, body.friendEmail || "");
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ok: true, ...state });
    }
    case "invite_friend": {
      if (!body.toEmail || !body.roomCode) {
        return NextResponse.json(
          { ok: false, message: "Missing invite target or room code." },
          { status: 400 }
        );
      }
      const res = await sendRoomInvite({
        fromEmail: user.email,
        fromName: user.name,
        fromImage: user.image,
        toEmail: body.toEmail,
        roomCode: body.roomCode,
        difficulty: body.difficulty || "easy",
        mode: body.mode || "race",
      });
      return NextResponse.json(res);
    }
    case "dismiss_invite": {
      await dismissInvite(user.email, body.inviteId || "");
      const state = await upsertUserAndGetSocialState(user);
      return NextResponse.json({ ok: true, ...state });
    }
    default:
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
}
