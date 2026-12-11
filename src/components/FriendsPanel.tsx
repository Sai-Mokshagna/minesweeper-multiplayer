"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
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
  const [feedback, setFeedback] = useState<{
    text: string;
    tone: "info" | "error" | "success";
  } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [invitedState, setInvitedState] = useState<{
    roomCode: string | null;
    emails: Record<string, boolean>;
  }>({ roomCode: null, emails: {} });
  const invitedSet =
    invitedState.roomCode === (currentRoom?.roomCode ?? null)
      ? invitedState.emails
      : {};
  const [submittingAction, setSubmittingAction] = useState(false);

  const onProfileNameRef = useRef(onProfileName);
  useEffect(() => {
    onProfileNameRef.current = onProfileName;
  }, [onProfileName]);

  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFeedback = useCallback(
    (text: string, tone: "info" | "error" | "success" = "info") => {
      setFeedback({ text, tone });
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = setTimeout(() => {
        setFeedback(null);
      }, 3500);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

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

  const fetchSocial = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch("/api/social", {
          headers: buildHeaders(),
          cache: "no-store",
          signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as SocialStateResponse;
        if (signal?.aborted) return;
        setSocial(data);
        if (data.profile?.name && onProfileNameRef.current) {
          onProfileNameRef.current(data.profile.name);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        // Ignore transient network errors
      }
    },
    [buildHeaders]
  );

  // Poll friends, online status, and room invites on mount/auth change and every 5s
  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) {
        void fetchSocial(controller.signal);
      }
    });

    const interval = setInterval(() => {
      void fetchSocial(controller.signal);
    }, 5000);

    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [fetchSocial]);

  // Sync current room presence to backend using primitive dependencies
  const presenceRoomCode = currentRoom?.roomCode ?? null;
  const presenceDifficulty = currentRoom?.difficulty ?? null;
  const presenceMode = currentRoom?.mode ?? null;
  const presencePlayerCount = currentRoom?.playerCount ?? null;

  useEffect(() => {
    if (!social.signedIn) return;
    const controller = new AbortController();
    const roomPayload = presenceRoomCode
      ? {
          roomCode: presenceRoomCode,
          difficulty: presenceDifficulty,
          mode: presenceMode,
          playerCount: presencePlayerCount,
        }
      : null;

    void fetch("/api/social", {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify({
        action: "update_presence",
        room: roomPayload,
      }),
      signal: controller.signal,
    }).catch(() => {
      // Ignore transient presence sync errors
    });

    return () => controller.abort();
  }, [
    social.signedIn,
    presenceRoomCode,
    presenceDifficulty,
    presenceMode,
    presencePlayerCount,
    buildHeaders,
  ]);

  const handleSocialAction = async (payload: Record<string, unknown>) => {
    setSubmittingAction(true);
    try {
      const res = await fetch("/api/social", {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify(payload),
      });
      let data: SocialStateResponse | null = null;
      try {
        data = (await res.json()) as SocialStateResponse;
      } catch {
        data = null;
      }
      if (!res.ok) {
        showFeedback(
          data?.message || `Action failed (${res.status}). Please try again.`,
          "error"
        );
        return;
      }
      if (data) {
        setSocial((prev) => ({ ...prev, ...data }));
        if (data.message) {
          showFeedback(data.message, "success");
        }
      }
    } catch {
      showFeedback("Network error. Please check your connection.", "error");
    } finally {
      setSubmittingAction(false);
    }
  };

  const handleGuestLogin = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = guestEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      showFeedback("Enter a valid email address.", "error");
      return;
    }
    const cleanName = guestName.trim() || cleanEmail.split("@")[0];
    setGuestEmail(cleanEmail);
    setGuestName(cleanName);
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

  const handleCopyFriendCode = async (code: string) => {
    try {
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        showFeedback("Clipboard not supported in this browser.", "error");
        return;
      }
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedCode(false), 1500);
    } catch {
      showFeedback("Could not copy friend code.", "error");
    }
  };

  const isDark = theme === "dark";
  const cardBg = isDark
    ? "bg-[#1e242b] border-[#303944] text-slate-100"
    : "bg-white border-slate-300 text-slate-900 shadow-sm";
  const subBg = isDark
    ? "bg-[#151a20] border-[#2b333d] text-slate-100"
    : "bg-slate-50 border-slate-200 text-slate-900";
  const mutedText = isDark ? "text-slate-400" : "text-slate-600";
  const accentText = isDark ? "text-sky-400" : "text-sky-700";

  const feedbackClass =
    feedback?.tone === "error"
      ? isDark
        ? "bg-red-500/15 border-red-500/35 text-red-300"
        : "bg-red-50 border-red-300 text-red-700"
      : feedback?.tone === "success"
        ? isDark
          ? "bg-emerald-500/15 border-emerald-500/35 text-emerald-300"
          : "bg-emerald-50 border-emerald-300 text-emerald-700"
        : isDark
          ? "bg-amber-500/15 border-amber-500/35 text-amber-300"
          : "bg-amber-50 border-amber-300 text-amber-800";

  // ---------------- SIGNED OUT VIEW ----------------
  if (!social.signedIn) {
    return (
      <div className={`rounded-xl border p-4 ${cardBg}`}>
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-bold text-sm flex items-center gap-2">
            <Users size={16} className={accentText} />
            Friends &amp; Invites
          </h2>
          <span
            className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
              isDark
                ? "bg-slate-800 border-slate-700 text-slate-300"
                : "bg-slate-100 border-slate-300 text-slate-700"
            }`}
          >
            Signed Out
          </span>
        </div>
        <p className={`text-xs mb-3 leading-relaxed ${mutedText}`}>
          Sign in to add friends, see online status, and send or accept 1-click room invites.
        </p>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              if (social.googleConfigured) {
                void signIn("google");
              } else {
                setShowGuestForm(true);
                showFeedback(
                  "Google OAuth is not configured on this server — use Quick Guest Profile below.",
                  "info"
                );
              }
            }}
            className={`w-full py-2 px-3 rounded-lg border font-semibold text-xs flex items-center justify-center gap-2 shadow-sm transition ${
              isDark
                ? "bg-white text-slate-900 border-slate-200 hover:bg-slate-100"
                : "bg-slate-900 text-white border-slate-900 hover:bg-slate-800"
            }`}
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
              className={`w-full py-1.5 px-3 rounded-lg border text-xs font-semibold flex items-center justify-center gap-1.5 transition ${
                isDark
                  ? "border-slate-700 hover:bg-slate-800 text-slate-200"
                  : "border-slate-300 hover:bg-slate-100 text-slate-700"
              }`}
            >
              <LogIn size={13} />
              Quick Guest Profile
            </button>
          )}
        </div>

        {showGuestForm && (
          <form onSubmit={handleGuestLogin} className="mt-3 space-y-2 pt-3 border-t border-current/10">
            <div>
              <label htmlFor="guest-email-input" className={`block text-[11px] font-semibold mb-1 ${mutedText}`}>
                Email
              </label>
              <input
                id="guest-email-input"
                type="email"
                required
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                placeholder="you@example.com"
                className={`w-full px-2.5 py-1.5 rounded-lg border text-xs focus:outline-none focus:ring-2 focus:ring-sky-500 ${subBg}`}
              />
            </div>
            <div>
              <label htmlFor="guest-name-input" className={`block text-[11px] font-semibold mb-1 ${mutedText}`}>
                Display Name
              </label>
              <input
                id="guest-name-input"
                type="text"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="Optional display name"
                className={`w-full px-2.5 py-1.5 rounded-lg border text-xs focus:outline-none focus:ring-2 focus:ring-sky-500 ${subBg}`}
              />
            </div>
            <div className="flex gap-1.5 pt-0.5">
              <button
                type="submit"
                className="flex-1 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition"
              >
                Continue as Guest
              </button>
              <button
                type="button"
                onClick={() => setShowGuestForm(false)}
                className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition ${
                  isDark
                    ? "border-slate-700 hover:bg-slate-800 text-slate-300"
                    : "border-slate-300 hover:bg-slate-100 text-slate-700"
                }`}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {feedback && (
          <p role="status" className={`mt-2.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium ${feedbackClass}`}>
            {feedback.text}
          </p>
        )}
      </div>
    );
  }

  // ---------------- SIGNED IN VIEW ----------------
  const profile = social.profile!;
  const friends = social.friends || [];
  const incoming = social.incomingRequests || [];
  const invites = social.invites || [];
  const isGoogleAuth = Boolean(session?.user?.email);

  return (
    <div className={`rounded-xl border p-4 space-y-3 ${cardBg}`}>
      {/* Profile Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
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
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold truncate">{profile.name}</span>
              <span
                className={`text-[10px] px-1.5 py-0.2 rounded font-semibold shrink-0 ${
                  isGoogleAuth
                    ? isDark
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                    : isDark
                      ? "bg-slate-700 text-slate-300"
                      : "bg-slate-200 text-slate-700"
                }`}
              >
                {isGoogleAuth ? "Google" : "Guest"}
              </span>
            </div>
            <div className={`flex items-center gap-1 text-[11px] ${mutedText}`}>
              <span>Code:</span>
              <button
                type="button"
                onClick={() => void handleCopyFriendCode(profile.friendCode)}
                aria-label={`Copy friend code ${profile.friendCode}`}
                className={`font-mono font-bold inline-flex items-center gap-1 hover:underline ${accentText}`}
              >
                {profile.friendCode}
                {copiedCode ? <Check size={11} /> : <Copy size={11} />}
              </button>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleSignOutAll}
          className={`p-1.5 rounded-lg border transition ${
            isDark
              ? "border-slate-700 hover:bg-slate-800 text-slate-300"
              : "border-slate-300 hover:bg-slate-100 text-slate-700"
          }`}
          title="Sign out"
          aria-label="Sign out"
        >
          <LogOut size={14} />
        </button>
      </div>

      {/* Incoming Room Invites */}
      {invites.length > 0 && (
        <div className="space-y-1.5">
          {invites.map((inv) => (
            <div
              key={inv.id}
              className={`p-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                isDark
                  ? "bg-emerald-500/15 border-emerald-500/35"
                  : "bg-emerald-50 border-emerald-300"
              }`}
            >
              <div className="min-w-0">
                <div
                  className={`font-bold flex items-center gap-1 truncate ${
                    isDark ? "text-emerald-300" : "text-emerald-800"
                  }`}
                >
                  <Bell size={12} />
                  {inv.fromName} invited you!
                </div>
                <div className={`text-[11px] ${mutedText}`}>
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
                  className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] transition"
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
                  className={`p-1 rounded-md transition ${
                    isDark ? "hover:bg-slate-700 text-slate-300" : "hover:bg-emerald-100 text-slate-700"
                  }`}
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
          <div className={`text-[11px] font-bold uppercase tracking-wide ${mutedText}`}>
            Friend Requests ({incoming.length})
          </div>
          {incoming.map((req) => (
            <div
              key={req.email}
              className={`p-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${subBg}`}
            >
              <span className="truncate font-semibold">{req.name}</span>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={submittingAction}
                  onClick={() =>
                    void handleSocialAction({
                      action: "accept_friend",
                      fromEmail: req.email,
                    })
                  }
                  className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold disabled:opacity-50"
                >
                  Accept
                </button>
                <button
                  type="button"
                  disabled={submittingAction}
                  onClick={() =>
                    void handleSocialAction({
                      action: "decline_friend",
                      fromEmail: req.email,
                    })
                  }
                  className={`px-2 py-0.5 rounded text-[11px] font-medium disabled:opacity-50 ${
                    isDark
                      ? "bg-slate-700 hover:bg-slate-600 text-slate-200"
                      : "bg-slate-200 hover:bg-slate-300 text-slate-800"
                  }`}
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
        <label htmlFor="add-friend-input" className="sr-only">
          Add friend by email or friend code
        </label>
        <input
          id="add-friend-input"
          type="text"
          value={friendInput}
          onChange={(e) => setFriendInput(e.target.value)}
          placeholder="Add friend by email or code..."
          className={`flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border text-xs focus:outline-none focus:ring-2 focus:ring-sky-500 ${subBg}`}
        />
        <button
          type="submit"
          disabled={submittingAction || !friendInput.trim()}
          className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1 transition shrink-0"
        >
          <UserPlus size={13} />
          Add
        </button>
      </form>

      {feedback && (
        <div role="status" className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium ${feedbackClass}`}>
          {feedback.text}
        </div>
      )}

      {/* Friends List */}
      <div>
        <div className={`text-[11px] font-bold uppercase tracking-wide mb-1.5 ${mutedText}`}>
          Friends ({friends.length})
        </div>
        {friends.length === 0 ? (
          <p className={`text-xs ${mutedText}`}>
            No friends yet. Share your code{" "}
            <span className="font-mono font-bold">{profile.friendCode}</span> or add by email.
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
                      f.online ? "bg-emerald-500" : isDark ? "bg-slate-500" : "bg-slate-400"
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="font-bold truncate">{f.name}</div>
                    <div className={`text-[11px] truncate ${mutedText}`}>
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
                        className="px-2 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold transition"
                      >
                        Join
                      </button>
                    )}

                  {currentRoom && (
                    <button
                      type="button"
                      disabled={submittingAction}
                      onClick={() => {
                        const rc = currentRoom.roomCode;
                        setInvitedState((prev) => ({
                          roomCode: rc,
                          emails: {
                            ...(prev.roomCode === rc ? prev.emails : {}),
                            [f.email]: true,
                          },
                        }));
                        void handleSocialAction({
                          action: "invite_friend",
                          toEmail: f.email,
                          roomCode: currentRoom.roomCode,
                          difficulty: currentRoom.difficulty,
                          mode: currentRoom.mode,
                        });
                      }}
                      className={`px-2 py-1 rounded-md text-white text-[11px] font-bold inline-flex items-center gap-1 transition disabled:opacity-60 ${
                        invitedSet[f.email]
                          ? "bg-emerald-700 hover:bg-emerald-600"
                          : "bg-emerald-600 hover:bg-emerald-500"
                      }`}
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
