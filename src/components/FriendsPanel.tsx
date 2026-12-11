"use client";

import React, { useCallback, useEffect, useState } from "react";
import { signIn, signOut, useSession } from "next-auth/react";
import {
  Bell,
  Check,
  Copy,
  LogIn,
  LogOut,
  Send,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type { DifficultyKey } from "@/lib/minesweeper";
import type { MultiplayerMode } from "@/lib/multiplayer";
import type { RoomInvite, UserProfile } from "@/lib/socialStore";

interface FriendWithOnline extends UserProfile {
  online: boolean;
}

interface SocialStateResponse {
  signedIn: boolean;
  googleConfigured: boolean;
  profile?: UserProfile;
  friends?: FriendWithOnline[];
  incomingRequests?: UserProfile[];
  outgoingRequests?: UserProfile[];
  invites?: RoomInvite[];
  message?: string;
}

interface FriendsPanelProps {
  theme: "dark" | "light";
  currentRoom: {
    roomCode: string;
    difficulty: DifficultyKey;
    mode: MultiplayerMode;
    playerCount: number;
  } | null;
  onJoinRoomCode: (code: string) => void;
  onProfileName?: (name: string) => void;
}

export function FriendsPanel({
  theme,
  currentRoom,
  onJoinRoomCode,
  onProfileName,
}: FriendsPanelProps) {
  const { data: session } = useSession();
  const [guestEmail, setGuestEmail] = useState("");
  const [guestName, setGuestName] = useState("");
  const [showGuestForm, setShowGuestForm] = useState(false);

  const [social, setSocial] = useState<SocialStateResponse>({
    signedIn: false,
    googleConfigured: false,
  });
  const [friendInput, setFriendInput] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [invitedSet, setInvitedSet] = useState<Record<string, boolean>>({});

  // Load saved guest fallback from localStorage if any
  useEffect(() => {
    if (typeof window === "undefined") return;
    const savedEmail = localStorage.getItem("msmp_guest_email") || "";
    const savedName = localStorage.getItem("msmp_guest_name") || "";
    Promise.resolve().then(() => {
      if (savedEmail) setGuestEmail(savedEmail);
      if (savedName) setGuestName(savedName);
    });
  }, []);

  const buildHeaders = useCallback((): HeadersInit => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (!session?.user?.email && guestEmail) {
      headers["x-guest-email"] = guestEmail;
      headers["x-guest-name"] = guestName || guestEmail.split("@")[0];
    }
    return headers;
  }, [session?.user?.email, guestEmail, guestName]);

  const fetchSocial = useCallback(async () => {
    try {
      const res = await fetch("/api/social", {
        headers: buildHeaders(),
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as SocialStateResponse;
      setSocial(data);
      if (data.profile?.name && onProfileName) {
        onProfileName(data.profile.name);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [buildHeaders, onProfileName]);

  // Poll friends, online status, and room invites every 5s
  useEffect(() => {
    const initial = setTimeout(() => {
      void fetchSocial();
    }, 50);
    const interval = setInterval(() => {
      void fetchSocial();
    }, 5000);
    return () => {
      clearTimeout(initial);
      clearInterval(interval);
    };
  }, [fetchSocial]);

  // Sync current room presence to backend
  useEffect(() => {
    if (!social.signedIn) return;
    void fetch("/api/social", {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify({
        action: "update_presence",
        room: currentRoom,
      }),
    });
  }, [
    social.signedIn,
    currentRoom?.roomCode,
    currentRoom?.difficulty,
    currentRoom?.mode,
    currentRoom?.playerCount,
    currentRoom,
    buildHeaders,
  ]);

  const handleSocialAction = async (payload: Record<string, unknown>) => {
    const res = await fetch("/api/social", {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as SocialStateResponse;
    setSocial((prev) => ({ ...prev, ...data }));
    if (data.message) {
      setFeedback(data.message);
      setTimeout(() => setFeedback(null), 3500);
    }
  };

  const handleGuestLogin = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = guestEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      setFeedback("Enter a valid email address.");
      return;
    }
    const cleanName = guestName.trim() || cleanEmail.split("@")[0];
    localStorage.setItem("msmp_guest_email", cleanEmail);
    localStorage.setItem("msmp_guest_name", cleanName);
    setShowGuestForm(false);
    void fetchSocial();
  };

  const handleSignOutAll = () => {
    localStorage.removeItem("msmp_guest_email");
    localStorage.removeItem("msmp_guest_name");
    setGuestEmail("");
    setGuestName("");
    if (session) {
      void signOut();
    } else {
      setSocial((prev) => ({ ...prev, signedIn: false, profile: undefined }));
    }
  };

  const cardBg =
    theme === "dark"
      ? "bg-[#232930] border-[#343d46] text-slate-100"
      : "bg-white border-slate-300 text-slate-900";
  const subBg =
    theme === "dark"
      ? "bg-[#1b2025] border-[#2e363f]"
      : "bg-slate-50 border-slate-200";

  // ---------------- SIGNED OUT VIEW ----------------
  if (!social.signedIn) {
    return (
      <div className={`rounded-xl border p-4 ${cardBg}`}>
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-bold text-sm flex items-center gap-2">
            <Users size={16} className="text-sky-400" />
            Google Friends & Invites
          </h2>
        </div>
        <p className="text-xs opacity-75 mb-3">
          Sign in with Google to add friends, see who is online, and invite or join their rooms in one click.
        </p>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              if (social.googleConfigured) {
                void signIn("google");
              } else {
                setShowGuestForm(true);
                setFeedback(
                  "Google OAuth keys (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET) are not set on Vercel yet — use Quick Email Profile below for now!"
                );
              }
            }}
            className="w-full py-2 px-3 rounded-lg bg-white text-slate-900 border border-slate-300 hover:bg-slate-100 font-bold text-xs flex items-center justify-center gap-2 shadow-sm transition"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
              />
            </svg>
            Sign in with Google
          </button>

          {!showGuestForm && (
            <button
              type="button"
              onClick={() => setShowGuestForm(true)}
              className="w-full py-1.5 px-3 rounded-lg border border-current/15 hover:bg-current/5 text-xs font-semibold flex items-center justify-center gap-1.5 transition"
            >
              <LogIn size={13} />
              Quick Email Profile (No OAuth Setup)
            </button>
          )}
        </div>

        {showGuestForm && (
          <form onSubmit={handleGuestLogin} className="mt-3 space-y-2">
            <input
              type="email"
              required
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
              placeholder="Your email (e.g. rohith@gmail.com)"
              className={`w-full px-2.5 py-1.5 rounded-lg border text-xs ${subBg}`}
            />
            <input
              type="text"
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              placeholder="Display name"
              className={`w-full px-2.5 py-1.5 rounded-lg border text-xs ${subBg}`}
            />
            <button
              type="submit"
              className="w-full py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition"
            >
              Continue
            </button>
          </form>
        )}

        {feedback && (
          <p className="mt-2 text-[11px] text-amber-400 font-medium">{feedback}</p>
        )}
      </div>
    );
  }

  // ---------------- SIGNED IN VIEW ----------------
  const profile = social.profile!;
  const friends = social.friends || [];
  const incoming = social.incomingRequests || [];
  const invites = social.invites || [];

  return (
    <div className={`rounded-xl border p-4 space-y-3 ${cardBg}`}>
      {/* Profile Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {profile.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={profile.image}
              alt={profile.name}
              className="w-8 h-8 rounded-full border border-current/20 shrink-0"
            />
          ) : (
            <div className="w-8 h-8 rounded-full bg-sky-600 text-white flex items-center justify-center text-xs font-bold shrink-0">
              {profile.name.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-bold truncate">{profile.name}</div>
            <div className="flex items-center gap-1.5 text-[10px] opacity-70">
              <span>Code:</span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(profile.friendCode);
                  setCopiedCode(true);
                  setTimeout(() => setCopiedCode(false), 1500);
                }}
                className="font-mono font-bold text-sky-400 inline-flex items-center gap-0.5 hover:underline"
              >
                {profile.friendCode}
                {copiedCode ? <Check size={10} /> : <Copy size={10} />}
              </button>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSignOutAll}
          className="p-1.5 rounded-lg border border-current/15 hover:bg-current/10 text-xs"
          title="Sign out"
        >
          <LogOut size={13} />
        </button>
      </div>

      {/* Incoming Room Invites */}
      {invites.length > 0 && (
        <div className="space-y-1.5">
          {invites.map((inv) => (
            <div
              key={inv.id}
              className="p-2.5 rounded-lg bg-emerald-500/15 border border-emerald-500/35 text-xs flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="font-bold text-emerald-300 flex items-center gap-1 truncate">
                  <Bell size={12} />
                  {inv.fromName} invited you!
                </div>
                <div className="text-[10px] opacity-80">
                  Room {inv.roomCode} · {inv.difficulty} · {inv.mode}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    onJoinRoomCode(inv.roomCode);
                    void handleSocialAction({
                      action: "dismiss_invite",
                      inviteId: inv.id,
                    });
                  }}
                  className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px]"
                >
                  Join
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleSocialAction({
                      action: "dismiss_invite",
                      inviteId: inv.id,
                    })
                  }
                  className="p-1 rounded hover:bg-current/10"
                  aria-label="Dismiss invite"
                >
                  <X size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Incoming Friend Requests */}
      {incoming.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold uppercase opacity-70">
            Friend Requests ({incoming.length})
          </div>
          {incoming.map((req) => (
            <div
              key={req.email}
              className={`p-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${subBg}`}
            >
              <span className="truncate font-semibold">{req.name}</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    void handleSocialAction({
                      action: "accept_friend",
                      fromEmail: req.email,
                    })
                  }
                  className="px-2 py-0.5 rounded bg-emerald-600 text-white text-[11px] font-bold"
                >
                  Accept
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleSocialAction({
                      action: "decline_friend",
                      fromEmail: req.email,
                    })
                  }
                  className="px-2 py-0.5 rounded bg-current/10 text-[11px]"
                >
                  Decline
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add Friend Form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const target = friendInput.trim();
          if (!target) return;
          setFriendInput("");
          void handleSocialAction({ action: "add_friend", target });
        }}
        className="flex gap-1.5"
      >
        <input
          type="text"
          value={friendInput}
          onChange={(e) => setFriendInput(e.target.value)}
          placeholder="Add friend by email or code..."
          className={`flex-1 px-2.5 py-1.5 rounded-lg border text-xs focus:outline-none focus:ring-1 focus:ring-sky-500 ${subBg}`}
        />
        <button
          type="submit"
          className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold inline-flex items-center gap-1 transition"
        >
          <UserPlus size={13} />
          Add
        </button>
      </form>

      {feedback && (
        <div className="text-[11px] text-sky-400 font-medium">{feedback}</div>
      )}

      {/* Friends List */}
      <div>
        <div className="text-[11px] font-bold uppercase opacity-70 mb-1.5">
          Friends ({friends.length})
        </div>
        {friends.length === 0 ? (
          <p className="text-xs opacity-60">
            No friends yet. Share your Friend Code ({profile.friendCode}) or add by email!
          </p>
        ) : (
          <div className="space-y-1.5 max-h-[200px] overflow-y-auto pr-1">
            {friends.map((f) => (
              <div
                key={f.email}
                className={`p-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${subBg}`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      f.online ? "bg-emerald-400" : "bg-slate-500"
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="font-bold truncate">{f.name}</div>
                    <div className="text-[10px] opacity-65 truncate">
                      {f.currentRoom
                        ? `In ${f.currentRoom.roomCode} (${f.currentRoom.difficulty})`
                        : f.online
                          ? "Online"
                          : "Offline"}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {f.currentRoom &&
                    f.currentRoom.roomCode !== currentRoom?.roomCode && (
                      <button
                        type="button"
                        onClick={() => onJoinRoomCode(f.currentRoom!.roomCode)}
                        className="px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold"
                      >
                        Join
                      </button>
                    )}

                  {currentRoom && (
                    <button
                      type="button"
                      onClick={() => {
                        setInvitedSet((prev) => ({ ...prev, [f.email]: true }));
                        void handleSocialAction({
                          action: "invite_friend",
                          toEmail: f.email,
                          roomCode: currentRoom.roomCode,
                          difficulty: currentRoom.difficulty,
                          mode: currentRoom.mode,
                        });
                      }}
                      className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold inline-flex items-center gap-1"
                    >
                      <Send size={10} />
                      {invitedSet[f.email] ? "Sent" : "Invite"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
