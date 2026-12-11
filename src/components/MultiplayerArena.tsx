"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type Peer from "peerjs";
import type { DataConnection } from "peerjs";
import {
  Check,
  Copy,
  Crown,
  Flag,
  LogOut,
  MessageSquare,
  Moon,
  Play,
  RotateCcw,
  Send,
  Sun,
  Trophy,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  Zap,
  ZoomIn,
} from "lucide-react";
import {
  DIFFICULTIES,
  calculate3BV,
  chordCell,
  countBoardStats,
  createEmptyBoard,
  populateMines,
  revealCell,
  toggleFlag,
  type CellState,
  type DifficultyKey,
  type GameStatus,
} from "@/lib/minesweeper";
import {
  Deduplicator,
  MAX_PLAYERS,
  PLAYER_COLORS,
  generateId,
  generateRoomCode,
  hostPeerId,
  safeSend,
  type ChatMessage,
  type MatchConfig,
  type PlayerInfo,
  type RoomPhase,
  type RoomSettings,
  type WireMessage,
} from "@/lib/multiplayer";
import { sound } from "@/lib/sound";
import { LedDisplay } from "./LedDisplay";
import { MinesweeperBoard } from "./MinesweeperBoard";
import { FriendsPanel } from "./FriendsPanel";

type SidebarTab = "leaderboard" | "chat" | "friends";

export function MultiplayerArena() {
  // User & Room entry state
  const [nickname, setNickname] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [inRoom, setInRoom] = useState(false);
  const [isHost, setIsHost] = useState(false);
  const [roomCode, setRoomCode] = useState("");
  const [connStatus, setConnStatus] = useState<
    "disconnected" | "connecting" | "connected" | "error"
  >("disconnected");
  const [connecting, setConnecting] = useState(false);
  const [connError, setConnError] = useState<string | null>(null);

  // Visual / UX preferences
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [tileSize, setTileSize] = useState<number>(28);
  const [soundOn, setSoundOn] = useState(true);
  const [flagMode, setFlagMode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isPressingCell, setIsPressingCell] = useState(false);
  const [activeTab, setActiveTab] = useState<SidebarTab>("leaderboard");
  const [unreadChat, setUnreadChat] = useState(0);

  // Room & Multiplayer state
  const [settings, setSettings] = useState<RoomSettings>({
    difficulty: "easy",
    mode: "race",
  });
  const [phase, setPhase] = useState<RoomPhase>("lobby");
  const [players, setPlayers] = useState<PlayerInfo[]>([]);
  const [match, setMatch] = useState<MatchConfig | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");

  // Local board state (used for Race, and mirrored from Host for Co-op)
  const [board, setBoard] = useState<CellState[][]>(() =>
    createEmptyBoard(DIFFICULTIES.easy.rows, DIFFICULTIES.easy.cols)
  );
  const [localStatus, setLocalStatus] = useState<GameStatus>("idle");
  const [raceInitialized, setRaceInitialized] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [board3BV, setBoard3BV] = useState(0);
  const [nowMs, setNowMs] = useState(0);
  const [myId, setMyId] = useState("");

  // Refs for networking & authoritative Host state
  const myIdRef = useRef<string>("");
  const peerRef = useRef<Peer | null>(null);
  const hostConnRef = useRef<DataConnection | null>(null);
  const guestConnsRef = useRef<Map<string, DataConnection>>(new Map());
  const bcRef = useRef<BroadcastChannel | null>(null);
  const dedupRef = useRef<Deduplicator>(new Deduplicator());
  const matchStartMsRef = useRef<number | null>(null);
  const lastCursorSentRef = useRef<number>(0);
  const board3BVRef = useRef<number>(0);

  // Authoritative host state refs
  const isHostRef = useRef(false);
  const roomCodeRef = useRef("");
  const settingsRef = useRef<RoomSettings>(settings);
  const phaseRef = useRef<RoomPhase>(phase);
  const playersRef = useRef<PlayerInfo[]>(players);
  const matchRef = useRef<MatchConfig | null>(match);
  const coopBoardRef = useRef<CellState[][] | null>(null);
  const coopInitRef = useRef<boolean>(false);

  // Guest transition tracking for sound cues
  const prevPhaseRef = useRef<RoomPhase>("lobby");
  const prevMyMinesHitRef = useRef<number>(0);

  // Timers & DOM refs
  const leaveDestroyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyLinkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stunExpiryTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const activeTabRef = useRef<SidebarTab>(activeTab);

  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  // Read ?room= from URL on mount
  useEffect(() => {
    if (typeof window === "undefined") return;
    const generated = generateId("player");
    myIdRef.current = generated;
    const params = new URLSearchParams(window.location.search);
    const code = params.get("room");
    const savedName = localStorage.getItem("msmp_nickname");
    Promise.resolve().then(() => {
      setMyId(generated);
      if (code) setJoinCode(code.toUpperCase().slice(0, 6));
      if (savedName) setNickname(savedName);
    });
  }, []);

  useEffect(() => {
    sound.enabled = soundOn;
  }, [soundOn]);

  // Auto-scroll room chat when new messages arrive
  useEffect(() => {
    if (activeTab !== "chat") return;
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [chat, activeTab]);

  // Elapsed match timer — only runs while a match clock is actively ticking
  const timerActive =
    phase === "playing" &&
    (settings.mode === "coop" ? players.length > 0 : localStatus === "playing");

  useEffect(() => {
    if (!timerActive) return;
    const interval = setInterval(() => {
      if (matchStartMsRef.current !== null) {
        const secs = Math.floor((Date.now() - matchStartMsRef.current) / 1000);
        setElapsedSec(Math.min(999, Math.max(0, secs)));
      }
    }, 250);
    return () => clearInterval(interval);
  }, [timerActive]);

  // Stun countdown ticker — only runs when at least one player is stunned in Co-op
  const hasStunnedPlayer =
    phase === "playing" &&
    settings.mode === "coop" &&
    players.some((p) => p.status === "stunned");

  useEffect(() => {
    if (!hasStunnedPlayer) return;
    Promise.resolve().then(() => setNowMs(Date.now()));
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => clearInterval(interval);
  }, [hasStunnedPlayer]);

  const clearStunTimers = useCallback(() => {
    for (const t of stunExpiryTimersRef.current) {
      clearTimeout(t);
    }
    stunExpiryTimersRef.current.clear();
  }, []);

  const destroyConnections = useCallback(() => {
    if (leaveDestroyTimerRef.current) {
      clearTimeout(leaveDestroyTimerRef.current);
      leaveDestroyTimerRef.current = null;
    }
    peerRef.current?.destroy();
    peerRef.current = null;
    hostConnRef.current = null;
    guestConnsRef.current.clear();
    bcRef.current?.close();
    bcRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      clearStunTimers();
      if (copyLinkTimerRef.current) clearTimeout(copyLinkTimerRef.current);
      destroyConnections();
    };
  }, [clearStunTimers, destroyConnections]);

  const appendChat = useCallback((msg: ChatMessage) => {
    setChat((prev) => [...prev.slice(-79), msg]);
    if (activeTabRef.current !== "chat") {
      setUnreadChat((c) => Math.min(99, c + 1));
    }
  }, []);

  const broadcastFromHost = useCallback((msg: WireMessage) => {
    for (const conn of guestConnsRef.current.values()) {
      safeSend(conn, msg);
    }
    bcRef.current?.postMessage(msg);
  }, []);

  const syncHostState = useCallback(() => {
    if (!isHostRef.current) return;
    const msg: WireMessage = {
      msgId: generateId("m"),
      type: "state_sync",
      roomCode: roomCodeRef.current,
      hostId: myIdRef.current,
      settings: settingsRef.current,
      phase: phaseRef.current,
      players: playersRef.current,
      match: matchRef.current,
      coopBoard:
        settingsRef.current.mode === "coop" ? coopBoardRef.current : null,
      coopInitialized: coopInitRef.current,
    };
    setPlayers([...playersRef.current]);
    setSettings({ ...settingsRef.current });
    setPhase(phaseRef.current);
    setMatch(matchRef.current);
    if (settingsRef.current.mode === "coop" && coopBoardRef.current) {
      setBoard(coopBoardRef.current);
    }
    broadcastFromHost(msg);
  }, [broadcastFromHost]);

  const sendToHost = useCallback((msg: WireMessage) => {
    if (isHostRef.current) return;
    if (hostConnRef.current) {
      safeSend(hostConnRef.current, msg);
    }
    bcRef.current?.postMessage(msg);
  }, []);

  // Setup local empty race board when a new match starts (mines populate on first click)
  const initRaceBoardForMatch = useCallback((m: MatchConfig) => {
    const cfg = DIFFICULTIES[m.difficulty];
    const empty = createEmptyBoard(cfg.rows, cfg.cols);
    setBoard(empty);
    setBoard3BV(0);
    board3BVRef.current = 0;
    setRaceInitialized(false);
    setLocalStatus("idle");
    setElapsedSec(0);
    matchStartMsRef.current = null;
  }, []);

  // Handle incoming wire messages (both Host and Guest)
  const handleWireMessage = useCallback(
    (msg: WireMessage, sourceConn?: DataConnection) => {
      if (dedupRef.current.has(msg.msgId)) return;

      if (isHostRef.current) {
        switch (msg.type) {
          case "join": {
            const existingIdx = playersRef.current.findIndex(
              (p) => p.id === msg.player.id
            );
            if (existingIdx === -1 && playersRef.current.length >= MAX_PLAYERS) {
              if (sourceConn) {
                safeSend(sourceConn, { msgId: generateId("m"), type: "room_full" });
              }
              return;
            }
            if (sourceConn) {
              guestConnsRef.current.set(msg.player.id, sourceConn);
            }
            if (existingIdx === -1) {
              const color =
                PLAYER_COLORS[playersRef.current.length % PLAYER_COLORS.length];
              const newPlayer: PlayerInfo = {
                id: msg.player.id,
                name: msg.player.name.slice(0, 18) || "Player",
                color,
                isHost: false,
                ready: true,
                status: phaseRef.current === "playing" ? "playing" : "lobby",
                progress: 0,
                revealedCount: 0,
                flagsCount: 0,
                minesHit: 0,
                finishTimeMs: null,
                threeBvPerSec: null,
                cursor: null,
                stunUntil: null,
                joinedAt: Date.now(),
              };
              playersRef.current = [...playersRef.current, newPlayer];
              const sysMsg: ChatMessage = {
                id: generateId("chat"),
                senderId: "system",
                senderName: "System",
                senderColor: "#94a3b8",
                text: `${newPlayer.name} joined the room (${playersRef.current.length}/${MAX_PLAYERS})`,
                timestamp: Date.now(),
                system: true,
              };
              appendChat(sysMsg);
              broadcastFromHost({
                msgId: generateId("m"),
                type: "chat",
                message: sysMsg,
              });
            }
            syncHostState();
            break;
          }
          case "player_ready": {
            playersRef.current = playersRef.current.map((p) =>
              p.id === msg.playerId ? { ...p, ready: msg.ready } : p
            );
            syncHostState();
            break;
          }
          case "race_progress": {
            playersRef.current = playersRef.current.map((p) =>
              p.id === msg.playerId
                ? {
                    ...p,
                    progress: msg.progress,
                    revealedCount: msg.revealedCount,
                    flagsCount: msg.flagsCount,
                    status: msg.status,
                    finishTimeMs: msg.finishTimeMs,
                    threeBvPerSec: msg.threeBvPerSec,
                  }
                : p
            );
            const allDone =
              playersRef.current.length > 0 &&
              playersRef.current.every(
                (p) => p.status === "won" || p.status === "lost"
              );
            if (allDone && phaseRef.current === "playing") {
              phaseRef.current = "finished";
            }
            syncHostState();
            break;
          }
          case "coop_action": {
            if (
              phaseRef.current !== "playing" ||
              settingsRef.current.mode !== "coop" ||
              !coopBoardRef.current ||
              !matchRef.current
            ) {
              return;
            }
            const now = Date.now();
            const actor = playersRef.current.find((p) => p.id === msg.playerId);
            if (!actor || (actor.stunUntil && actor.stunUntil > now)) {
              return;
            }

            let currentBoard = coopBoardRef.current;
            const cfg = DIFFICULTIES[settingsRef.current.difficulty];
            const targetCell = currentBoard[msg.row]?.[msg.col];
            if (!targetCell) return;

            // Only initialize mines and start the shared clock on the first valid unflagged reveal
            if (
              !coopInitRef.current &&
              msg.action === "reveal" &&
              !targetCell.isFlagged &&
              !targetCell.isRevealed
            ) {
              currentBoard = populateMines(
                currentBoard,
                cfg.mines,
                matchRef.current.seed,
                msg.row,
                msg.col
              );
              coopInitRef.current = true;
              matchStartMsRef.current = now;
              matchRef.current = {
                ...matchRef.current,
                startedAt: now,
              };
            }

            if (msg.action === "flag") {
              const res = toggleFlag(currentBoard, msg.row, msg.col, msg.playerId);
              coopBoardRef.current = res.board;
              if (res.changed) {
                if (msg.playerId === myIdRef.current) {
                  if (res.flagged) sound.playFlag();
                  else sound.playUnflag();
                }
                playersRef.current = playersRef.current.map((p) =>
                  p.id === msg.playerId
                    ? {
                        ...p,
                        flagsCount: Math.max(
                          0,
                          p.flagsCount + (res.flagged ? 1 : -1)
                        ),
                      }
                    : p
                );
              }
            } else {
              const res =
                msg.action === "chord"
                  ? chordCell(currentBoard, msg.row, msg.col, msg.playerId, false)
                  : revealCell(currentBoard, msg.row, msg.col, msg.playerId, false);

              coopBoardRef.current = res.board;
              const stats = countBoardStats(res.board);
              const pct =
                stats.totalSafe > 0
                  ? Math.round((stats.revealedSafe / stats.totalSafe) * 100)
                  : 0;

              if (res.hitMine) {
                if (msg.playerId === myIdRef.current) {
                  sound.playMine();
                }
                const stunUntil = Date.now() + 3000;
                playersRef.current = playersRef.current.map((p) =>
                  p.id === msg.playerId
                    ? {
                        ...p,
                        minesHit: p.minesHit + 1,
                        stunUntil,
                        status: "stunned",
                        progress: pct,
                      }
                    : { ...p, progress: pct }
                );
                const sysMsg: ChatMessage = {
                  id: generateId("chat"),
                  senderId: "system",
                  senderName: "System",
                  senderColor: "#ef4444",
                  text: `💥 ${actor.name} hit a mine! (3s cooldown)`,
                  timestamp: Date.now(),
                  system: true,
                };
                appendChat(sysMsg);
                broadcastFromHost({
                  msgId: generateId("m"),
                  type: "chat",
                  message: sysMsg,
                });

                // Schedule stun expiry cleanup so leaderboard does not stay stuck on "Stunned"
                const stunnedPlayerId = msg.playerId;
                const timer = setTimeout(() => {
                  stunExpiryTimersRef.current.delete(timer);
                  if (!isHostRef.current || phaseRef.current !== "playing") return;
                  let changed = false;
                  playersRef.current = playersRef.current.map((p) => {
                    if (
                      p.id === stunnedPlayerId &&
                      p.status === "stunned" &&
                      p.stunUntil &&
                      p.stunUntil <= Date.now()
                    ) {
                      changed = true;
                      return { ...p, status: "playing", stunUntil: null };
                    }
                    return p;
                  });
                  if (changed) {
                    syncHostState();
                  }
                }, 3050);
                stunExpiryTimersRef.current.add(timer);
              } else {
                if (res.revealedCount > 0 && msg.playerId === myIdRef.current && !res.won) {
                  if (msg.action === "chord") sound.playChord();
                  else sound.playReveal();
                }
                playersRef.current = playersRef.current.map((p) =>
                  p.id === msg.playerId
                    ? {
                        ...p,
                        revealedCount: p.revealedCount + res.revealedCount,
                        progress: pct,
                        status: p.status === "stunned" ? "stunned" : "playing",
                      }
                    : { ...p, progress: pct }
                );
              }

              // Always check win even if res.hitMine was also true on a chord
              if (res.won) {
                sound.playWin();
                phaseRef.current = "finished";
                const elapsed = matchStartMsRef.current
                  ? Date.now() - matchStartMsRef.current
                  : 0;
                playersRef.current = playersRef.current.map((p) => ({
                  ...p,
                  status: "won",
                  stunUntil: null,
                  progress: 100,
                  finishTimeMs: elapsed,
                }));
              }
            }
            syncHostState();
            break;
          }
          case "cursor": {
            playersRef.current = playersRef.current.map((p) =>
              p.id === msg.playerId ? { ...p, cursor: msg.cursor } : p
            );
            setPlayers([...playersRef.current]);
            broadcastFromHost(msg);
            break;
          }
          case "chat": {
            appendChat(msg.message);
            broadcastFromHost(msg);
            break;
          }
          case "leave": {
            const leaver = playersRef.current.find((p) => p.id === msg.playerId);
            playersRef.current = playersRef.current.filter(
              (p) => p.id !== msg.playerId
            );
            guestConnsRef.current.delete(msg.playerId);
            if (leaver) {
              const sysMsg: ChatMessage = {
                id: generateId("chat"),
                senderId: "system",
                senderName: "System",
                senderColor: "#94a3b8",
                text: `${leaver.name} left the room`,
                timestamp: Date.now(),
                system: true,
              };
              appendChat(sysMsg);
              broadcastFromHost({
                msgId: generateId("m"),
                type: "chat",
                message: sysMsg,
              });
            }
            syncHostState();
            break;
          }
        }
      } else {
        // Guest handling
        switch (msg.type) {
          case "room_full": {
            setConnStatus("error");
            setConnecting(false);
            setConnError(`Room is full (max ${MAX_PLAYERS} players).`);
            break;
          }
          case "state_sync": {
            setRoomCode(msg.roomCode);
            setSettings(msg.settings);
            setPhase(msg.phase);
            setPlayers(msg.players);

            const prevMatchId = matchRef.current?.seed;
            const prevPhase = prevPhaseRef.current;
            prevPhaseRef.current = msg.phase;
            matchRef.current = msg.match;
            setMatch(msg.match);

            const myPlayer = msg.players.find((p) => p.id === myIdRef.current);
            const myMinesHit = myPlayer?.minesHit ?? 0;
            if (
              msg.settings.mode === "coop" &&
              myMinesHit > prevMyMinesHitRef.current
            ) {
              sound.playMine();
            }
            prevMyMinesHitRef.current = myMinesHit;

            if (msg.settings.mode === "coop") {
              if (prevPhase === "playing" && msg.phase === "finished") {
                sound.playWin();
              }
              if (msg.coopBoard) {
                setBoard(msg.coopBoard);
              } else {
                const cfg = DIFFICULTIES[msg.settings.difficulty];
                setBoard(createEmptyBoard(cfg.rows, cfg.cols));
              }
              if (msg.coopInitialized && msg.match && msg.match.startedAt > 0) {
                matchStartMsRef.current = msg.match.startedAt;
              } else {
                matchStartMsRef.current = null;
                setElapsedSec(0);
              }
            } else if (
              msg.match &&
              msg.match.seed !== prevMatchId &&
              msg.phase === "playing"
            ) {
              initRaceBoardForMatch(msg.match);
            } else if (msg.phase === "lobby") {
              const cfg = DIFFICULTIES[msg.settings.difficulty];
              setBoard(createEmptyBoard(cfg.rows, cfg.cols));
              setLocalStatus("idle");
              setRaceInitialized(false);
              setBoard3BV(0);
              board3BVRef.current = 0;
              setElapsedSec(0);
              matchStartMsRef.current = null;
            }
            break;
          }
          case "cursor": {
            setPlayers((prev) =>
              prev.map((p) =>
                p.id === msg.playerId ? { ...p, cursor: msg.cursor } : p
              )
            );
            break;
          }
          case "chat": {
            appendChat(msg.message);
            break;
          }
        }
      }
    },
    [appendChat, broadcastFromHost, initRaceBoardForMatch, syncHostState]
  );

  // Leave room cleanly: send leave packet first, then delay transport teardown ~80ms
  const leaveRoom = useCallback(() => {
    clearStunTimers();

    const shouldSendLeave = !isHostRef.current && inRoom;
    if (shouldSendLeave) {
      sendToHost({
        msgId: generateId("m"),
        type: "leave",
        playerId: myIdRef.current,
      });
    }

    const peerToDestroy = peerRef.current;
    const bcToClose = bcRef.current;
    peerRef.current = null;
    hostConnRef.current = null;
    guestConnsRef.current.clear();
    bcRef.current = null;

    if (leaveDestroyTimerRef.current) {
      clearTimeout(leaveDestroyTimerRef.current);
    }
    if (shouldSendLeave) {
      leaveDestroyTimerRef.current = setTimeout(() => {
        leaveDestroyTimerRef.current = null;
        peerToDestroy?.destroy();
        bcToClose?.close();
      }, 80);
    } else {
      peerToDestroy?.destroy();
      bcToClose?.close();
    }

    coopBoardRef.current = null;
    coopInitRef.current = false;
    prevPhaseRef.current = "lobby";
    prevMyMinesHitRef.current = 0;
    matchStartMsRef.current = null;

    const cfg = DIFFICULTIES[settingsRef.current.difficulty];
    setBoard(createEmptyBoard(cfg.rows, cfg.cols));
    setElapsedSec(0);
    setLocalStatus("idle");
    setRaceInitialized(false);
    setBoard3BV(0);
    board3BVRef.current = 0;

    setInRoom(false);
    setIsHost(false);
    isHostRef.current = false;
    setConnecting(false);
    setConnStatus("disconnected");
    setConnError(null);
    setPlayers([]);
    playersRef.current = [];
    setChat([]);
    setUnreadChat(0);
    setMatch(null);
    matchRef.current = null;
    setPhase("lobby");
    phaseRef.current = "lobby";
  }, [clearStunTimers, inRoom, sendToHost]);

  // Create a new multiplayer room (Host)
  const createRoomRef = useRef<((attempt?: number) => Promise<void>) | null>(null);
  const createRoom = useCallback(async (attempt = 0) => {
    if (connecting && attempt === 0) return;
    destroyConnections();
    clearStunTimers();

    const cleanName = nickname.trim() || "Host";
    localStorage.setItem("msmp_nickname", cleanName);
    const code = generateRoomCode();

    setConnecting(true);
    setConnStatus("connecting");
    setConnError(null);
    setRoomCode(code);
    roomCodeRef.current = code;
    setIsHost(true);
    isHostRef.current = true;
    setInRoom(true);

    const hostPlayer: PlayerInfo = {
      id: myIdRef.current,
      name: cleanName,
      color: PLAYER_COLORS[0],
      isHost: true,
      ready: true,
      status: "lobby",
      progress: 0,
      revealedCount: 0,
      flagsCount: 0,
      minesHit: 0,
      finishTimeMs: null,
      threeBvPerSec: null,
      cursor: null,
      stunUntil: null,
      joinedAt: Date.now(),
    };
    playersRef.current = [hostPlayer];
    setPlayers([hostPlayer]);
    setPhase("lobby");
    phaseRef.current = "lobby";
    prevPhaseRef.current = "lobby";
    prevMyMinesHitRef.current = 0;
    coopBoardRef.current = null;
    coopInitRef.current = false;
    setElapsedSec(0);
    setLocalStatus("idle");
    setRaceInitialized(false);
    setBoard3BV(0);
    board3BVRef.current = 0;
    matchStartMsRef.current = null;

    const cfg = DIFFICULTIES[settingsRef.current.difficulty];
    setBoard(createEmptyBoard(cfg.rows, cfg.cols));

    const sysMsg: ChatMessage = {
      id: generateId("chat"),
      senderId: "system",
      senderName: "System",
      senderColor: "#10b981",
      text: `Room ${code} created. Share the invite link for up to ${MAX_PLAYERS} players!`,
      timestamp: Date.now(),
      system: true,
    };
    setChat([sysMsg]);
    setUnreadChat(0);

    // BroadcastChannel for local multi-tab testing
    const bc = new BroadcastChannel(`msmp-channel-${code}`);
    bc.onmessage = (ev) => handleWireMessage(ev.data as WireMessage);
    bcRef.current = bc;

    try {
      const { default: PeerCtor } = await import("peerjs");
      const peer = new PeerCtor(hostPeerId(code));
      peerRef.current = peer;

      peer.on("open", () => {
        setConnStatus("connected");
        setConnecting(false);
      });

      peer.on("connection", (conn) => {
        conn.on("data", (data) => {
          handleWireMessage(data as WireMessage, conn);
        });
        conn.on("close", () => {
          for (const [pid, c] of guestConnsRef.current.entries()) {
            if (c === conn) {
              handleWireMessage({
                msgId: generateId("m"),
                type: "leave",
                playerId: pid,
              });
              break;
            }
          }
        });
      });

      peer.on("error", (err) => {
        const peerErrType = (err as { type?: string })?.type;
        if (peerErrType === "unavailable-id" && attempt < 2) {
          void createRoomRef.current?.(attempt + 1);
          return;
        }
        setConnStatus("error");
        setConnecting(false);
        setConnError(
          peerErrType === "unavailable-id"
            ? "Room ID was already taken. Leave and create a new room to retry."
            : "WebRTC signaling error. Same-browser tabs still work."
        );
      });
    } catch {
      setConnStatus("error");
      setConnecting(false);
      setConnError("Could not initialize WebRTC.");
    }
  }, [clearStunTimers, connecting, destroyConnections, handleWireMessage, nickname]);

  useEffect(() => {
    createRoomRef.current = createRoom;
  }, [createRoom]);

  // Join an existing room (Guest)
  const joinRoom = async (codeOverride?: string) => {
    if (connecting) return;
    const cleanCode = (codeOverride ?? joinCode).trim().toUpperCase();
    if (cleanCode.length < 4) {
      setConnError("Enter a valid 6-character room code.");
      return;
    }

    destroyConnections();
    clearStunTimers();

    const cleanName = nickname.trim() || `Player${Math.floor(Math.random() * 90 + 10)}`;
    localStorage.setItem("msmp_nickname", cleanName);

    // Reset board & match state before connecting
    const cfg = DIFFICULTIES[settingsRef.current.difficulty];
    setBoard(createEmptyBoard(cfg.rows, cfg.cols));
    setLocalStatus("idle");
    setRaceInitialized(false);
    setBoard3BV(0);
    board3BVRef.current = 0;
    setElapsedSec(0);
    matchStartMsRef.current = null;
    coopBoardRef.current = null;
    coopInitRef.current = false;
    prevPhaseRef.current = "lobby";
    prevMyMinesHitRef.current = 0;

    setConnecting(true);
    setConnStatus("connecting");
    setConnError(null);
    setRoomCode(cleanCode);
    roomCodeRef.current = cleanCode;
    setIsHost(false);
    isHostRef.current = false;
    setInRoom(true);
    setChat([]);
    setUnreadChat(0);

    const bc = new BroadcastChannel(`msmp-channel-${cleanCode}`);
    bc.onmessage = (ev) => handleWireMessage(ev.data as WireMessage);
    bcRef.current = bc;

    // Also announce via BroadcastChannel immediately for same-browser tabs
    bc.postMessage({
      msgId: generateId("m"),
      type: "join",
      player: { id: myIdRef.current, name: cleanName },
    } satisfies WireMessage);

    try {
      const { default: PeerCtor } = await import("peerjs");
      const peer = new PeerCtor(`msmp-g-${myIdRef.current}`);
      peerRef.current = peer;

      peer.on("open", () => {
        const conn = peer.connect(hostPeerId(cleanCode), { reliable: true });
        hostConnRef.current = conn;

        conn.on("open", () => {
          setConnStatus("connected");
          setConnecting(false);
          safeSend(conn, {
            msgId: generateId("m"),
            type: "join",
            player: { id: myIdRef.current, name: cleanName },
          });
        });

        conn.on("data", (data) => {
          handleWireMessage(data as WireMessage, conn);
        });

        conn.on("close", () => {
          setConnStatus("error");
          setConnecting(false);
          setConnError("Host disconnected.");
        });

        conn.on("error", () => {
          setConnStatus("error");
          setConnecting(false);
          setConnError("Failed to connect to room host.");
        });
      });

      peer.on("error", (err) => {
        const peerErrType = (err as { type?: string })?.type;
        setConnStatus("error");
        setConnecting(false);
        setConnError(
          peerErrType === "peer-unavailable"
            ? `Room ${cleanCode} not found. Check the code and try again.`
            : "Room not found or WebRTC unavailable."
        );
      });
    } catch {
      setConnStatus("error");
      setConnecting(false);
      setConnError("Could not initialize WebRTC.");
    }
  };

  // Host starts or restarts a match
  const startMatch = useCallback(() => {
    if (!isHostRef.current) return;
    clearStunTimers();

    const cfg = DIFFICULTIES[settingsRef.current.difficulty];
    const startRow = Math.floor(Math.random() * cfg.rows);
    const startCol = Math.floor(Math.random() * cfg.cols);
    const newMatch: MatchConfig = {
      seed: generateId("seed"),
      difficulty: settingsRef.current.difficulty,
      mode: settingsRef.current.mode,
      startRow,
      startCol,
      // In Co-op, startedAt is set when the first valid reveal happens
      startedAt: settingsRef.current.mode === "coop" ? 0 : Date.now(),
    };

    matchRef.current = newMatch;
    phaseRef.current = "playing";
    playersRef.current = playersRef.current.map((p) => ({
      ...p,
      status: "playing",
      progress: 0,
      revealedCount: 0,
      flagsCount: 0,
      minesHit: 0,
      finishTimeMs: null,
      threeBvPerSec: null,
      stunUntil: null,
    }));

    if (settingsRef.current.mode === "coop") {
      coopBoardRef.current = createEmptyBoard(cfg.rows, cfg.cols);
      coopInitRef.current = false;
      setBoard(coopBoardRef.current);
      setElapsedSec(0);
      matchStartMsRef.current = null;
    } else {
      initRaceBoardForMatch(newMatch);
    }

    syncHostState();
  }, [clearStunTimers, initRaceBoardForMatch, syncHostState]);

  const changeSettings = (partial: Partial<RoomSettings>) => {
    if (!isHostRef.current) return;
    settingsRef.current = { ...settingsRef.current, ...partial };
    setSettings({ ...settingsRef.current });
    if (partial.difficulty === "expert" && tileSize > 26) {
      setTileSize(24);
    }

    if (phaseRef.current !== "playing") {
      const cfg = DIFFICULTIES[settingsRef.current.difficulty];
      setBoard(createEmptyBoard(cfg.rows, cfg.cols));
      coopBoardRef.current = null;
      coopInitRef.current = false;
      setElapsedSec(0);
      setLocalStatus("idle");
      setRaceInitialized(false);
      setBoard3BV(0);
      board3BVRef.current = 0;
      matchStartMsRef.current = null;

      if (phaseRef.current === "finished") {
        phaseRef.current = "lobby";
        setPhase("lobby");
        matchRef.current = null;
        setMatch(null);
        playersRef.current = playersRef.current.map((p) => ({
          ...p,
          status: "lobby",
          progress: 0,
          revealedCount: 0,
          flagsCount: 0,
          minesHit: 0,
          finishTimeMs: null,
          threeBvPerSec: null,
          stunUntil: null,
        }));
      }
    }
    syncHostState();
  };

  // Race mode local move handlers
  const handleRaceReveal = (row: number, col: number, isChord = false) => {
    if (phase !== "playing" || localStatus === "won" || localStatus === "lost") {
      return;
    }

    const clickedCell = board[row]?.[col];
    if (!clickedCell) return;

    let currentBoard = board;
    let active3BV = board3BVRef.current;

    if (!raceInitialized && match) {
      // Do not initialize or start timer if clicking a flagged cell
      if (isChord || clickedCell.isFlagged) return;

      const cfg = DIFFICULTIES[match.difficulty];
      currentBoard = populateMines(
        board,
        cfg.mines,
        match.seed,
        row,
        col
      );
      active3BV = calculate3BV(currentBoard);
      board3BVRef.current = active3BV;
      setBoard3BV(active3BV);
      setRaceInitialized(true);
    }

    if (localStatus === "idle") {
      setLocalStatus("playing");
      matchStartMsRef.current = Date.now();
    }

    const res = isChord
      ? chordCell(currentBoard, row, col, myIdRef.current, true)
      : revealCell(currentBoard, row, col, myIdRef.current, true);

    setBoard(res.board);

    const stats = countBoardStats(res.board);
    const pct =
      stats.totalSafe > 0
        ? Math.round((stats.revealedSafe / stats.totalSafe) * 100)
        : 0;

    let nextStatus: PlayerInfo["status"] = "playing";
    let finishTimeMs: number | null = null;
    let threeBvPerSec: number | null = null;

    if (res.hitMine) {
      sound.playMine();
      setLocalStatus("lost");
      nextStatus = "lost";
      finishTimeMs = matchStartMsRef.current
        ? Date.now() - matchStartMsRef.current
        : 0;
    } else if (res.won) {
      sound.playWin();
      setLocalStatus("won");
      nextStatus = "won";
      finishTimeMs = matchStartMsRef.current
        ? Date.now() - matchStartMsRef.current
        : 0;
      const secs = Math.max(0.1, finishTimeMs / 1000);
      threeBvPerSec = Number((active3BV / secs).toFixed(2));
    } else if (res.revealedCount > 0) {
      if (isChord) sound.playChord();
      else sound.playReveal();
    }

    const progressMsg: WireMessage = {
      msgId: generateId("m"),
      type: "race_progress",
      playerId: myIdRef.current,
      progress: pct,
      revealedCount: stats.revealedSafe,
      flagsCount: stats.flagsPlaced,
      status: nextStatus,
      finishTimeMs,
      threeBvPerSec,
    };

    if (isHostRef.current) handleWireMessage(progressMsg);
    else sendToHost(progressMsg);
  };

  const handleRaceFlag = (row: number, col: number) => {
    if (phase !== "playing" || localStatus === "won" || localStatus === "lost") {
      return;
    }
    const res = toggleFlag(board, row, col, myIdRef.current);
    if (!res.changed) return;

    setBoard(res.board);
    if (res.flagged) sound.playFlag();
    else sound.playUnflag();

    const stats = countBoardStats(res.board);
    const pct =
      stats.totalSafe > 0
        ? Math.round((stats.revealedSafe / stats.totalSafe) * 100)
        : 0;

    // Keep "idle" status when flagging before first reveal
    const reportedStatus: PlayerInfo["status"] =
      localStatus === "idle" ? "lobby" : localStatus;

    const msg: WireMessage = {
      msgId: generateId("m"),
      type: "race_progress",
      playerId: myIdRef.current,
      progress: pct,
      revealedCount: stats.revealedSafe,
      flagsCount: stats.flagsPlaced,
      status: reportedStatus,
      finishTimeMs: null,
      threeBvPerSec: null,
    };
    if (isHostRef.current) handleWireMessage(msg);
    else sendToHost(msg);
  };

  // Derived stats
  const diffCfg = DIFFICULTIES[settings.difficulty];
  const boardStats = useMemo(() => countBoardStats(board), [board]);
  const remainingMines =
    diffCfg.mines - boardStats.flagsPlaced - boardStats.minesExploded;
  const me = players.find((p) => p.id === myId);
  const isStunned = Boolean(me?.stunUntil && me.stunUntil > nowMs);
  const stunRemaining = me?.stunUntil
    ? Math.max(0, Math.ceil((me.stunUntil - nowMs) / 1000))
    : 0;

  // Unified board action callbacks
  const onCellReveal = (row: number, col: number) => {
    if (settings.mode === "coop") {
      if (phase !== "playing" || isStunned) return;
      const cell = board[row]?.[col];
      if (!cell || cell.isRevealed || cell.isFlagged) return;
      const msg: WireMessage = {
        msgId: generateId("m"),
        type: "coop_action",
        playerId: myIdRef.current,
        action: "reveal",
        row,
        col,
      };
      if (isHostRef.current) {
        handleWireMessage(msg);
      } else {
        sound.playReveal();
        sendToHost(msg);
      }
    } else {
      handleRaceReveal(row, col, false);
    }
  };

  const onCellChord = (row: number, col: number) => {
    if (settings.mode === "coop") {
      if (phase !== "playing" || isStunned) return;
      const msg: WireMessage = {
        msgId: generateId("m"),
        type: "coop_action",
        playerId: myIdRef.current,
        action: "chord",
        row,
        col,
      };
      if (isHostRef.current) {
        handleWireMessage(msg);
      } else {
        sound.playChord();
        sendToHost(msg);
      }
    } else {
      handleRaceReveal(row, col, true);
    }
  };

  const onCellFlag = (row: number, col: number) => {
    if (settings.mode === "coop") {
      if (phase !== "playing" || isStunned) return;
      const cell = board[row]?.[col];
      if (!cell || cell.isRevealed) return;
      const msg: WireMessage = {
        msgId: generateId("m"),
        type: "coop_action",
        playerId: myIdRef.current,
        action: "flag",
        row,
        col,
      };
      if (isHostRef.current) {
        handleWireMessage(msg);
      } else {
        if (cell.isFlagged) sound.playUnflag();
        else sound.playFlag();
        sendToHost(msg);
      }
    } else {
      handleRaceFlag(row, col);
    }
  };

  const onCursorMove = (cursor: { row: number; col: number } | null) => {
    if (settings.mode !== "coop" || phase !== "playing") return;
    const now = Date.now();
    if (cursor && now - lastCursorSentRef.current < 80) return;
    lastCursorSentRef.current = now;

    const msg: WireMessage = {
      msgId: generateId("m"),
      type: "cursor",
      playerId: myIdRef.current,
      cursor,
    };
    if (isHostRef.current) broadcastFromHost(msg);
    else sendToHost(msg);
  };

  const sendChat = (e: React.FormEvent) => {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;
    const currentMe = players.find((p) => p.id === myIdRef.current);
    const chatMsg: ChatMessage = {
      id: generateId("chat"),
      senderId: myIdRef.current,
      senderName: currentMe?.name || nickname || "Player",
      senderColor: currentMe?.color || "#3b82f6",
      text: text.slice(0, 200),
      timestamp: Date.now(),
    };
    setChatInput("");
    if (isHostRef.current) {
      appendChat(chatMsg);
      broadcastFromHost({
        msgId: generateId("m"),
        type: "chat",
        message: chatMsg,
      });
    } else {
      sendToHost({
        msgId: generateId("m"),
        type: "chat",
        message: chatMsg,
      });
    }
  };

  const copyInviteLink = async () => {
    if (typeof window === "undefined") return;
    const url = `${window.location.origin}/?room=${roomCode}`;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopiedLink(true);
        if (copyLinkTimerRef.current) clearTimeout(copyLinkTimerRef.current);
        copyLinkTimerRef.current = setTimeout(() => setCopiedLink(false), 2000);
      }
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const handleProfileName = useCallback((name: string) => {
    setNickname((prev) => (prev.trim() ? prev : name));
  }, []);

  const currentRoomSummary = useMemo(
    () =>
      inRoom
        ? {
            roomCode,
            difficulty: settings.difficulty,
            mode: settings.mode,
            playerCount: players.length,
          }
        : null,
    [inRoom, roomCode, settings.difficulty, settings.mode, players.length]
  );

  const playerColorsMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of players) map[p.id] = p.color;
    return map;
  }, [players]);

  const remoteCursors = useMemo(
    () =>
      settings.mode === "coop"
        ? players.filter((p) => p.id !== myId && p.cursor !== null)
        : [],
    [players, settings.mode, myId]
  );

  const sortedPlayers = useMemo(() => {
    return [...players].sort((a, b) => {
      const rank = (s: PlayerInfo["status"]) =>
        s === "won" ? 0 : s === "playing" || s === "stunned" ? 1 : s === "lobby" ? 2 : 3;
      const ra = rank(a.status);
      const rb = rank(b.status);
      if (ra !== rb) return ra - rb;
      if (a.status === "won" && b.status === "won") {
        return (a.finishTimeMs ?? 999999) - (b.finishTimeMs ?? 999999);
      }
      return b.progress - a.progress;
    });
  }, [players]);

  const smileyEmoji = useMemo(() => {
    if (localStatus === "lost" || isStunned) return "😵";
    if (localStatus === "won" || (settings.mode === "coop" && phase === "finished")) {
      return "😎";
    }
    if (isPressingCell) return "😮";
    return "🙂";
  }, [localStatus, isStunned, settings.mode, phase, isPressingCell]);

  const isDark = theme === "dark";
  const mutedText = isDark ? "text-slate-400" : "text-slate-600";

  // ---------------- LOBBY ENTRY SCREEN (MULTIPLAYER ONLY) ----------------
  if (!inRoom) {
    return (
      <div
        className={`min-h-screen flex flex-col items-center justify-center p-4 sm:p-6 transition-colors ${
          isDark
            ? "bg-[#151a20] text-slate-100"
            : "bg-slate-100 text-slate-900"
        }`}
      >
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-5 items-start">
          <div
            className={`w-full rounded-2xl border p-6 sm:p-8 shadow-xl ${
              isDark
                ? "bg-[#1e242b] border-[#303944]"
                : "bg-white border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between gap-3 mb-6">
              <div className="flex items-center gap-3">
                <div
                  className={`w-11 h-11 rounded-xl border flex items-center justify-center text-2xl shrink-0 ${
                    isDark
                      ? "bg-emerald-500/15 border-emerald-500/30"
                      : "bg-emerald-50 border-emerald-200"
                  }`}
                >
                  💣
                </div>
                <div>
                  <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
                    Minesweeper Multiplayer
                  </h1>
                  <p className={`text-xs sm:text-sm ${mutedText}`}>
                    Competitive Race &amp; Co-op · Up to {MAX_PLAYERS} Players per Room
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTheme(isDark ? "light" : "dark")}
                className={`p-2 rounded-lg border transition ${
                  isDark
                    ? "border-slate-700 hover:bg-slate-800 text-slate-200"
                    : "border-slate-300 hover:bg-slate-100 text-slate-700"
                }`}
                title="Toggle Dark / Light Theme"
                aria-label="Toggle Dark / Light Theme"
              >
                {isDark ? <Sun size={18} /> : <Moon size={18} />}
              </button>
            </div>

            <div className="space-y-5">
              <div>
                <label
                  htmlFor="nickname-input"
                  className={`block text-xs font-bold uppercase tracking-wider mb-1.5 ${mutedText}`}
                >
                  Your Nickname
                </label>
                <input
                  id="nickname-input"
                  type="text"
                  maxLength={18}
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value)}
                  placeholder="Enter your display name"
                  className={`w-full px-3.5 py-2.5 rounded-lg border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                    isDark
                      ? "bg-[#151a20] border-[#303944] text-white placeholder:text-slate-500"
                      : "bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400"
                  }`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Create Room Card */}
                <div
                  className={`rounded-xl border p-4 flex flex-col justify-between ${
                    isDark
                      ? "bg-[#151a20] border-[#2b333d]"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  <div>
                    <h2 className="font-bold text-sm mb-3 flex items-center gap-2">
                      <Crown
                        size={16}
                        className={isDark ? "text-amber-400" : "text-amber-600"}
                      />
                      Create Room
                    </h2>

                    <div className="space-y-3 mb-4">
                      <div>
                        <span
                          className={`text-[11px] uppercase font-bold block mb-1.5 ${mutedText}`}
                        >
                          Difficulty
                        </span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(["easy", "intermediate", "expert"] as DifficultyKey[]).map(
                            (d) => (
                              <button
                                key={d}
                                type="button"
                                onClick={() =>
                                  setSettings((s) => {
                                    const next = { ...s, difficulty: d };
                                    settingsRef.current = next;
                                    return next;
                                  })
                                }
                                className={`py-1.5 px-1 rounded-md text-xs font-semibold transition ${
                                  settings.difficulty === d
                                    ? "bg-emerald-600 text-white shadow-sm"
                                    : isDark
                                      ? "bg-slate-800 hover:bg-slate-700 text-slate-200"
                                      : "bg-white border border-slate-300 hover:bg-slate-100 text-slate-800"
                                }`}
                              >
                                {DIFFICULTIES[d].shortLabel}
                              </button>
                            )
                          )}
                        </div>
                        <p className={`text-[11px] mt-1.5 ${mutedText}`}>
                          {DIFFICULTIES[settings.difficulty].cols}×
                          {DIFFICULTIES[settings.difficulty].rows} ·{" "}
                          {DIFFICULTIES[settings.difficulty].mines} mines
                        </p>
                      </div>

                      <div>
                        <span
                          className={`text-[11px] uppercase font-bold block mb-1.5 ${mutedText}`}
                        >
                          Mode
                        </span>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setSettings((s) => {
                                const next = { ...s, mode: "race" as const };
                                settingsRef.current = next;
                                return next;
                              })
                            }
                            className={`py-1.5 px-2 rounded-md text-xs font-semibold transition ${
                              settings.mode === "race"
                                ? "bg-sky-600 text-white shadow-sm"
                                : isDark
                                  ? "bg-slate-800 hover:bg-slate-700 text-slate-200"
                                  : "bg-white border border-slate-300 hover:bg-slate-100 text-slate-800"
                            }`}
                          >
                            Race (Same Seed)
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSettings((s) => {
                                const next = { ...s, mode: "coop" as const };
                                settingsRef.current = next;
                                return next;
                              })
                            }
                            className={`py-1.5 px-2 rounded-md text-xs font-semibold transition ${
                              settings.mode === "coop"
                                ? "bg-sky-600 text-white shadow-sm"
                                : isDark
                                  ? "bg-slate-800 hover:bg-slate-700 text-slate-200"
                                  : "bg-white border border-slate-300 hover:bg-slate-100 text-slate-800"
                            }`}
                          >
                            Co-op (Shared)
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={connecting}
                    onClick={() => void createRoom(0)}
                    className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow"
                  >
                    <Play size={16} />
                    {connecting ? "Creating Room..." : "Create Room"}
                  </button>
                </div>

                {/* Join Room Card */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void joinRoom();
                  }}
                  className={`rounded-xl border p-4 flex flex-col justify-between ${
                    isDark
                      ? "bg-[#151a20] border-[#2b333d]"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  <div>
                    <h2 className="font-bold text-sm mb-2 flex items-center gap-2">
                      <Users
                        size={16}
                        className={isDark ? "text-sky-400" : "text-sky-700"}
                      />
                      Join Existing Room
                    </h2>
                    <p className={`text-xs mb-3 leading-relaxed ${mutedText}`}>
                      Enter the 6-character room code shared by the host, or open their invite link directly.
                    </p>
                    <label htmlFor="join-code-input" className="sr-only">
                      Room Code
                    </label>
                    <input
                      id="join-code-input"
                      type="text"
                      maxLength={6}
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                      placeholder="ROOM CODE"
                      className={`w-full px-3 py-2.5 rounded-lg border text-center font-mono text-base font-bold tracking-widest uppercase focus:outline-none focus:ring-2 focus:ring-sky-500 mb-3 ${
                        isDark
                          ? "bg-[#1e242b] border-[#303944] text-white placeholder:text-slate-500"
                          : "bg-white border-slate-300 text-slate-900 placeholder:text-slate-400"
                      }`}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={connecting}
                    className="w-full py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow"
                  >
                    <Wifi size={16} />
                    {connecting ? "Connecting..." : "Join Room"}
                  </button>
                </form>
              </div>

              {connError && (
                <div
                  role="alert"
                  className={`p-3 rounded-lg border text-xs font-semibold ${
                    isDark
                      ? "bg-red-500/15 border-red-500/35 text-red-300"
                      : "bg-red-50 border-red-300 text-red-700"
                  }`}
                >
                  {connError}
                </div>
              )}

              <div
                className={`text-xs flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-current/10 ${mutedText}`}
              >
                <span>Easy (9×9 · 10) · Medium (16×16 · 40) · Expert (30×16 · 99)</span>
                <span>Left-click: Reveal/Chord · Right-click: Flag</span>
              </div>
            </div>
          </div>

          <FriendsPanel
            theme={theme}
            currentRoom={null}
            onJoinRoomCode={(code) => {
              setJoinCode(code);
              void joinRoom(code);
            }}
            onProfileName={handleProfileName}
          />
        </div>
      </div>
    );
  }

  // ---------------- MULTIPLAYER ARENA ----------------
  return (
    <div
      className={`min-h-screen flex flex-col transition-colors ${
        isDark
          ? "bg-[#151a20] text-slate-100"
          : "bg-[#e2e5e9] text-slate-900"
      }`}
    >
      {/* Top Navbar */}
      <header
        className={`border-b px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 ${
          isDark
            ? "bg-[#1e242b] border-[#303944]"
            : "bg-white border-slate-300 shadow-xs"
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-xl" aria-hidden="true">
            💣
          </span>
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="font-extrabold text-sm sm:text-base tracking-tight">
              Minesweeper Multiplayer
            </span>
            <span
              className={`px-2 py-0.5 rounded font-mono text-xs font-bold border ${
                isDark
                  ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/35"
                  : "bg-emerald-50 text-emerald-800 border-emerald-300"
              }`}
            >
              {roomCode}
            </span>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                connStatus === "connected"
                  ? isDark
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-emerald-100 text-emerald-800"
                  : connStatus === "connecting"
                    ? isDark
                      ? "bg-amber-500/15 text-amber-300"
                      : "bg-amber-100 text-amber-800"
                    : isDark
                      ? "bg-red-500/15 text-red-300"
                      : "bg-red-100 text-red-800"
              }`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              {connStatus === "connected"
                ? isHost
                  ? "Host"
                  : "Connected"
                : connStatus}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void copyInviteLink()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition"
          >
            {copiedLink ? <Check size={14} /> : <Copy size={14} />}
            {copiedLink ? "Copied Invite!" : "Copy Invite"}
          </button>

          <button
            type="button"
            onClick={() => setSoundOn((s) => !s)}
            className={`p-1.5 rounded-lg border transition ${
              isDark
                ? "border-slate-700 hover:bg-slate-800 text-slate-200"
                : "border-slate-300 hover:bg-slate-100 text-slate-700"
            }`}
            title={soundOn ? "Mute sounds" : "Enable sounds"}
            aria-label={soundOn ? "Mute sounds" : "Enable sounds"}
          >
            {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>

          <button
            type="button"
            onClick={() => setTheme(isDark ? "light" : "dark")}
            className={`p-1.5 rounded-lg border transition ${
              isDark
                ? "border-slate-700 hover:bg-slate-800 text-slate-200"
                : "border-slate-300 hover:bg-slate-100 text-slate-700"
            }`}
            title="Switch Light / Dark theme"
            aria-label="Switch Light / Dark theme"
          >
            {isDark ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <button
            type="button"
            onClick={leaveRoom}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold transition"
          >
            <LogOut size={14} />
            Leave
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto p-3 sm:p-5 grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-5 items-start">
        {/* Left: Game Toolbar & Classic Board */}
        <section className="flex flex-col w-full min-w-0">
          {/* Toolbar */}
          <div
            className={`w-full mb-4 p-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
              isDark
                ? "bg-[#1e242b] border-[#303944]"
                : "bg-white border-slate-300 shadow-xs"
            }`}
          >
            {/* Difficulty pills */}
            <div className="flex flex-wrap items-center gap-1">
              {(["easy", "intermediate", "expert"] as DifficultyKey[]).map(
                (d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={!isHost || phase === "playing"}
                    onClick={() => changeSettings({ difficulty: d })}
                    className={`px-2.5 py-1 rounded-md text-xs font-bold transition ${
                      settings.difficulty === d
                        ? "bg-emerald-600 text-white"
                        : isDark
                          ? "hover:bg-slate-800 text-slate-200 disabled:opacity-45"
                          : "hover:bg-slate-100 text-slate-800 disabled:opacity-45"
                    }`}
                  >
                    {DIFFICULTIES[d].shortLabel} ({DIFFICULTIES[d].cols}×
                    {DIFFICULTIES[d].rows})
                  </button>
                )
              )}
            </div>

            {/* Mode pills */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!isHost || phase === "playing"}
                onClick={() => changeSettings({ mode: "race" })}
                className={`px-2.5 py-1 rounded-md text-xs font-bold transition ${
                  settings.mode === "race"
                    ? "bg-sky-600 text-white"
                    : isDark
                      ? "hover:bg-slate-800 text-slate-200 disabled:opacity-45"
                      : "hover:bg-slate-100 text-slate-800 disabled:opacity-45"
                }`}
              >
                Race (Same Seed)
              </button>
              <button
                type="button"
                disabled={!isHost || phase === "playing"}
                onClick={() => changeSettings({ mode: "coop" })}
                className={`px-2.5 py-1 rounded-md text-xs font-bold transition ${
                  settings.mode === "coop"
                    ? "bg-sky-600 text-white"
                    : isDark
                      ? "hover:bg-slate-800 text-slate-200 disabled:opacity-45"
                      : "hover:bg-slate-100 text-slate-800 disabled:opacity-45"
                }`}
              >
                Co-op (Shared)
              </button>
            </div>

            {/* Zoom & Flag mode */}
            <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFlagMode((f) => !f)}
                  aria-pressed={flagMode}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-bold border transition ${
                  flagMode
                    ? "bg-red-600 text-white border-red-600"
                    : isDark
                      ? "border-slate-700 hover:bg-slate-800 text-slate-200"
                      : "border-slate-300 hover:bg-slate-100 text-slate-800"
                }`}
                title="Toggle Flag Mode (for touchscreens/trackpads)"
              >
                <Flag size={13} />
                {flagMode ? "Flag ON" : "Flag"}
              </button>

              {settings.mode === "race" && board3BV > 0 && (
                <span
                  className={`px-2 py-0.5 rounded text-[11px] font-mono font-bold ${
                    isDark
                      ? "bg-slate-800 text-slate-300"
                      : "bg-slate-100 text-slate-700"
                  }`}
                >
                  3BV: {board3BV}
                </span>
              )}

              <div className="flex items-center gap-1.5 text-xs">
                <ZoomIn size={14} className={mutedText} aria-hidden="true" />
                <input
                  type="range"
                  min={18}
                  max={38}
                  step={2}
                  value={tileSize}
                  onChange={(e) => setTileSize(Number(e.target.value))}
                  className="w-20 accent-emerald-500"
                  aria-label="Board zoom"
                />
              </div>
            </div>
          </div>

          {/* Connection Error Banner */}
          {connError && (
            <div
              role="alert"
              className={`mb-3 px-4 py-2 rounded-lg border text-xs sm:text-sm font-semibold ${
                isDark
                  ? "bg-red-500/15 border-red-500/35 text-red-300"
                  : "bg-red-50 border-red-300 text-red-700"
              }`}
            >
              {connError}
            </div>
          )}

          {/* Status Banners */}
          <div className="flex flex-col items-center gap-2 mb-3">
            {phase === "lobby" && (
              <div
                role="status"
                aria-live="polite"
                className={`px-4 py-2 rounded-lg border text-xs sm:text-sm font-semibold flex items-center gap-2 ${
                  isDark
                    ? "bg-amber-500/15 border-amber-500/30 text-amber-300"
                    : "bg-amber-50 border-amber-300 text-amber-800"
                }`}
              >
                <Users size={16} />
                {isHost
                  ? `Waiting in lobby (${players.length}/${MAX_PLAYERS} players). Click "Start Multiplayer Match" when ready!`
                  : `Waiting for Host to start the match (${players.length}/${MAX_PLAYERS} players)...`}
              </div>
            )}

            {isStunned && (
              <div
                role="status"
                aria-live="polite"
                className={`px-4 py-2 rounded-lg border text-xs sm:text-sm font-bold flex items-center gap-2 animate-pulse ${
                  isDark
                    ? "bg-red-500/20 border-red-500/40 text-red-300"
                    : "bg-red-50 border-red-300 text-red-700"
                }`}
              >
                <Zap size={16} />
                Mine Hit! Stunned for {stunRemaining}s...
              </div>
            )}

            {phase === "finished" && (
              <div
                role="status"
                aria-live="polite"
                className={`px-4 py-2 rounded-lg border text-xs sm:text-sm font-bold flex items-center gap-2 ${
                  isDark
                    ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                    : "bg-emerald-50 border-emerald-300 text-emerald-800"
                }`}
              >
                <Trophy size={16} />
                {settings.mode === "coop"
                  ? `Team cleared the board in ${elapsedSec}s!`
                  : `Round finished! Top player: ${sortedPlayers[0]?.name ?? "-"}`}
              </div>
            )}
          </div>

          {/* Scroll-safe Classic Minesweeper Frame (no items-center on scroll container) */}
          <div className="w-full overflow-x-auto pb-2">
            <div
              className={`mx-auto w-fit p-3 rounded-sm border-[3px] shadow-2xl ${
                isDark
                  ? "bg-[#384048] border-t-[#5c6773] border-l-[#5c6773] border-b-[#1d2227] border-r-[#1d2227]"
                  : "bg-[#c0c0c0] border-t-[#ffffff] border-l-[#ffffff] border-b-[#7b7b7b] border-r-[#7b7b7b]"
              }`}
            >
              {/* Board Top Header */}
              <div
                className={`flex items-center justify-between px-2.5 py-2 mb-2.5 border-[3px] ${
                  isDark
                    ? "bg-[#2a3036] border-t-[#1d2227] border-l-[#1d2227] border-b-[#5b6570] border-r-[#5b6570]"
                    : "bg-[#bdbdbd] border-t-[#7b7b7b] border-l-[#7b7b7b] border-b-[#ffffff] border-r-[#ffffff]"
                }`}
              >
                <LedDisplay
                  value={remainingMines}
                  theme={theme}
                  label="Remaining mines"
                />

                <button
                  type="button"
                  disabled={!isHost}
                  onClick={() => {
                    if (isHost) startMatch();
                  }}
                  title={
                    isHost
                      ? "Start / Restart Match"
                      : "Only the Host can start a new round"
                  }
                  aria-label={
                    isHost
                      ? "Start or restart match"
                      : "Match status indicator (host only)"
                  }
                  className={`w-10 h-10 flex items-center justify-center text-2xl rounded-sm border-2 transition disabled:cursor-default ${
                    isHost ? "active:translate-y-px cursor-pointer" : "opacity-90"
                  } ${
                    isDark
                      ? "bg-[#46505a] border-t-[#64717e] border-l-[#64717e] border-b-[#252b31] border-r-[#252b31]"
                      : "bg-[#c0c0c0] border-t-[#ffffff] border-l-[#ffffff] border-b-[#7b7b7b] border-r-[#7b7b7b]"
                  }`}
                >
                  {smileyEmoji}
                </button>

                <LedDisplay value={elapsedSec} theme={theme} label="Timer" />
              </div>

              {/* Grid */}
              <MinesweeperBoard
                board={board}
                theme={theme}
                tileSize={tileSize}
                disabled={
                  phase !== "playing" ||
                  isStunned ||
                  (settings.mode === "race" &&
                    (localStatus === "won" || localStatus === "lost"))
                }
                flagMode={flagMode}
                startHint={null}
                remoteCursors={remoteCursors}
                playerColors={playerColorsMap}
                onReveal={onCellReveal}
                onFlag={onCellFlag}
                onChord={onCellChord}
                onCursorMove={onCursorMove}
                onPressChange={setIsPressingCell}
              />
            </div>
          </div>

          {/* Host Start / New Round Button */}
          {isHost && (
            <div className="mt-3 flex justify-center">
              <button
                type="button"
                onClick={startMatch}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm shadow-lg transition"
              >
                {phase === "lobby" ? (
                  <>
                    <Play size={16} /> Start Multiplayer Match
                  </>
                ) : (
                  <>
                    <RotateCcw size={16} /> New Round (Same Room)
                  </>
                )}
              </button>
            </div>
          )}
        </section>

        {/* Right: Tabbed Leaderboard, Chat & Friends */}
        <aside className="w-full space-y-3">
          {/* Tab Switcher */}
          <div
            role="tablist"
            aria-label="Room panels"
            className={`grid grid-cols-3 gap-1 p-1 rounded-xl border ${
              isDark
                ? "bg-[#1e242b] border-[#303944]"
                : "bg-white border-slate-300 shadow-xs"
            }`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "leaderboard"}
              onClick={() => setActiveTab("leaderboard")}
              className={`py-1.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                activeTab === "leaderboard"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : isDark
                    ? "text-slate-300 hover:bg-slate-800"
                    : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <Trophy size={13} />
              <span>Players ({players.length})</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "chat"}
              onClick={() => {
                setActiveTab("chat");
                setUnreadChat(0);
              }}
              className={`py-1.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition relative ${
                activeTab === "chat"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : isDark
                    ? "text-slate-300 hover:bg-slate-800"
                    : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <MessageSquare size={13} />
              <span>Chat</span>
              {unreadChat > 0 && activeTab !== "chat" && (
                <span className="px-1.5 py-0.2 rounded-full bg-red-600 text-white text-[10px] font-bold">
                  {unreadChat}
                </span>
              )}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "friends"}
              onClick={() => setActiveTab("friends")}
              className={`py-1.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition ${
                activeTab === "friends"
                  ? "bg-emerald-600 text-white shadow-xs"
                  : isDark
                    ? "text-slate-300 hover:bg-slate-800"
                    : "text-slate-700 hover:bg-slate-100"
              }`}
            >
              <Users size={13} />
              <span>Friends</span>
            </button>
          </div>

          {/* Tab Panel: Leaderboard */}
          {activeTab === "leaderboard" && (
            <div
              className={`rounded-xl border p-4 ${
                isDark
                  ? "bg-[#1e242b] border-[#303944]"
                  : "bg-white border-slate-300 shadow-xs"
              }`}
            >
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-bold text-sm flex items-center gap-2">
                  <Users
                    size={16}
                    className={isDark ? "text-emerald-400" : "text-emerald-700"}
                  />
                  Leaderboard
                </h2>
                <span
                  className={`text-[11px] px-2 py-0.5 rounded-full font-semibold ${
                    isDark
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-emerald-100 text-emerald-800"
                  }`}
                >
                  {players.length} / {MAX_PLAYERS} Players
                </span>
              </div>

              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {sortedPlayers.map((p, idx) => (
                  <div
                    key={p.id}
                    className={`p-2.5 rounded-lg border text-xs ${
                      isDark
                        ? "bg-[#151a20] border-[#2b333d]"
                        : "bg-slate-50 border-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`font-mono text-[11px] w-4 ${mutedText}`}>
                          #{idx + 1}
                        </span>
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: p.color }}
                        />
                        <span className="font-bold truncate">
                          {p.name}
                          {p.id === myId && " (You)"}
                        </span>
                        {p.isHost && (
                          <Crown
                            size={12}
                            className={`shrink-0 ${
                              isDark ? "text-amber-400" : "text-amber-600"
                            }`}
                            aria-label="Room host"
                          />
                        )}
                      </div>

                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                          p.status === "won"
                            ? isDark
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-emerald-100 text-emerald-800"
                            : p.status === "lost"
                              ? isDark
                                ? "bg-red-500/20 text-red-300"
                                : "bg-red-100 text-red-800"
                              : p.status === "stunned"
                                ? isDark
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-amber-100 text-amber-800"
                                : isDark
                                  ? "bg-sky-500/15 text-sky-300"
                                  : "bg-sky-100 text-sky-800"
                        }`}
                      >
                        {p.status === "won" && p.finishTimeMs !== null
                          ? `🏆 ${(p.finishTimeMs / 1000).toFixed(1)}s`
                          : p.status === "lost"
                            ? "💥 Mine"
                            : p.status === "stunned"
                              ? "⚡ Stunned"
                              : p.status === "playing"
                                ? `${p.progress}%`
                                : "Ready"}
                      </span>
                    </div>

                    <div
                      className={`w-full h-1.5 rounded-full overflow-hidden ${
                        isDark ? "bg-slate-800" : "bg-slate-200"
                      }`}
                    >
                      <div
                        className="h-full transition-all duration-200"
                        style={{
                          width: `${p.progress}%`,
                          backgroundColor: p.color,
                        }}
                      />
                    </div>

                    <div
                      className={`flex items-center justify-between text-[11px] mt-1 ${mutedText}`}
                    >
                      <span>
                        Cells: {p.revealedCount} · Flags: {p.flagsCount}
                      </span>
                      {p.threeBvPerSec !== null && (
                        <span>{p.threeBvPerSec} 3BV/s</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Tab Panel: Room Chat */}
          {activeTab === "chat" && (
            <div
              className={`rounded-xl border p-4 flex flex-col h-[420px] ${
                isDark
                  ? "bg-[#1e242b] border-[#303944]"
                  : "bg-white border-slate-300 shadow-xs"
              }`}
            >
              <h2 className="font-bold text-sm mb-2">Room Chat &amp; Feed</h2>
              <div
                ref={chatScrollRef}
                className="flex-1 overflow-y-auto space-y-1.5 text-xs mb-2.5 pr-1"
              >
                {chat.length === 0 ? (
                  <p className={`text-xs ${mutedText}`}>No messages yet.</p>
                ) : (
                  chat.map((m) => (
                    <div
                      key={m.id}
                      className={m.system ? `italic ${mutedText}` : ""}
                    >
                      {!m.system && (
                        <span
                          className="font-bold mr-1.5"
                          style={{ color: m.senderColor }}
                        >
                          {m.senderName}:
                        </span>
                      )}
                      <span>{m.text}</span>
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={sendChat} className="flex gap-1.5">
                <label htmlFor="room-chat-input" className="sr-only">
                  Chat message
                </label>
                <input
                  id="room-chat-input"
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Say hi to the room..."
                  className={`flex-1 px-2.5 py-1.5 rounded-lg border text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                    isDark
                      ? "bg-[#151a20] border-[#303944] text-white placeholder:text-slate-500"
                      : "bg-slate-50 border-slate-300 text-slate-900 placeholder:text-slate-400"
                  }`}
                />
                <button
                  type="submit"
                  className="p-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white transition"
                  aria-label="Send message"
                >
                  <Send size={14} />
                </button>
              </form>
            </div>
          )}

          {/* Tab Panel: Friends */}
          {activeTab === "friends" && (
            <FriendsPanel
              theme={theme}
              currentRoom={currentRoomSummary}
              onJoinRoomCode={(code) => {
                leaveRoom();
                setJoinCode(code);
                void joinRoom(code);
              }}
              onProfileName={handleProfileName}
            />
          )}
        </aside>
      </main>
    </div>
  );
}
