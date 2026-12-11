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
  const [connError, setConnError] = useState<string | null>(null);

  // Visual / UX preferences (matching minesweeper.online)
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [tileSize, setTileSize] = useState<number>(28);
  const [soundOn, setSoundOn] = useState(true);
  const [flagMode, setFlagMode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [isPressingCell, setIsPressingCell] = useState(false);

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

  // Authoritative host state refs
  const isHostRef = useRef(false);
  const roomCodeRef = useRef("");
  const settingsRef = useRef<RoomSettings>(settings);
  const phaseRef = useRef<RoomPhase>(phase);
  const playersRef = useRef<PlayerInfo[]>(players);
  const matchRef = useRef<MatchConfig | null>(match);
  const coopBoardRef = useRef<CellState[][] | null>(null);
  const coopInitRef = useRef<boolean>(false);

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

  // Live timer & stun ticker
  useEffect(() => {
    const interval = setInterval(() => {
      setNowMs(Date.now());
      if (
        phase === "playing" &&
        matchStartMsRef.current !== null &&
        (settings.mode === "coop" || localStatus === "playing")
      ) {
        const secs = Math.floor((Date.now() - matchStartMsRef.current) / 1000);
        setElapsedSec(Math.min(999, secs));
      }
    }, 250);
    return () => clearInterval(interval);
  }, [phase, localStatus, settings.mode]);

  const appendChat = useCallback((msg: ChatMessage) => {
    setChat((prev) => [...prev.slice(-79), msg]);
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

  // Setup local race board when a new match starts
  const initRaceBoardForMatch = useCallback((m: MatchConfig) => {
    const cfg = DIFFICULTIES[m.difficulty];
    const empty = createEmptyBoard(cfg.rows, cfg.cols);
    const populated = populateMines(
      empty,
      cfg.mines,
      m.seed,
      m.startRow,
      m.startCol
    );
    setBoard(populated);
    setBoard3BV(calculate3BV(populated));
    setRaceInitialized(true);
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
            // Check if all players in race are done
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
            const actor = playersRef.current.find((p) => p.id === msg.playerId);
            if (!actor || (actor.stunUntil && actor.stunUntil > Date.now())) {
              return;
            }

            let currentBoard = coopBoardRef.current;
            const cfg = DIFFICULTIES[settingsRef.current.difficulty];

            if (!coopInitRef.current && msg.action === "reveal") {
              currentBoard = populateMines(
                currentBoard,
                cfg.mines,
                matchRef.current.seed,
                msg.row,
                msg.col
              );
              coopInitRef.current = true;
              matchStartMsRef.current = Date.now();
            }

            if (msg.action === "flag") {
              const res = toggleFlag(currentBoard, msg.row, msg.col, msg.playerId);
              coopBoardRef.current = res.board;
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
                const stunUntil = Date.now() + 3000;
                playersRef.current = playersRef.current.map((p) =>
                  p.id === msg.playerId
                    ? { ...p, minesHit: p.minesHit + 1, stunUntil, status: "stunned" }
                    : p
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
              } else {
                playersRef.current = playersRef.current.map((p) =>
                  p.id === msg.playerId
                    ? {
                        ...p,
                        revealedCount: p.revealedCount + res.revealedCount,
                        progress: pct,
                        status: res.won ? "won" : "playing",
                      }
                    : { ...p, progress: pct, status: res.won ? "won" : p.status }
                );
                if (res.won) {
                  phaseRef.current = "finished";
                  const elapsed = matchStartMsRef.current
                    ? Date.now() - matchStartMsRef.current
                    : 0;
                  playersRef.current = playersRef.current.map((p) => ({
                    ...p,
                    status: "won",
                    finishTimeMs: elapsed,
                  }));
                }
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
            setConnError(`Room is full (max ${MAX_PLAYERS} players).`);
            break;
          }
          case "state_sync": {
            setRoomCode(msg.roomCode);
            setSettings(msg.settings);
            setPhase(msg.phase);
            setPlayers(msg.players);

            const prevMatchId = matchRef.current?.seed;
            matchRef.current = msg.match;
            setMatch(msg.match);

            if (msg.settings.mode === "coop") {
              if (msg.coopBoard) {
                setBoard(msg.coopBoard);
              } else {
                const cfg = DIFFICULTIES[msg.settings.difficulty];
                setBoard(createEmptyBoard(cfg.rows, cfg.cols));
              }
              if (msg.coopInitialized && matchStartMsRef.current === null && msg.match) {
                matchStartMsRef.current = msg.match.startedAt;
              }
              if (!msg.coopInitialized) {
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

  // Cleanup connections on unmount or leave
  const leaveRoom = useCallback(() => {
    if (!isHostRef.current && inRoom) {
      sendToHost({
        msgId: generateId("m"),
        type: "leave",
        playerId: myIdRef.current,
      });
    }
    peerRef.current?.destroy();
    peerRef.current = null;
    hostConnRef.current = null;
    guestConnsRef.current.clear();
    bcRef.current?.close();
    bcRef.current = null;

    setInRoom(false);
    setIsHost(false);
    isHostRef.current = false;
    setConnStatus("disconnected");
    setConnError(null);
    setPlayers([]);
    setChat([]);
    setMatch(null);
    matchRef.current = null;
    setPhase("lobby");
    phaseRef.current = "lobby";
  }, [inRoom, sendToHost]);

  useEffect(() => {
    return () => {
      peerRef.current?.destroy();
      bcRef.current?.close();
    };
  }, []);

  // Create a new multiplayer room (Host)
  const createRoom = async () => {
    const cleanName = nickname.trim() || "Host";
    localStorage.setItem("msmp_nickname", cleanName);
    const code = generateRoomCode();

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

    const cfg = DIFFICULTIES[settingsRef.current.difficulty];
    setBoard(createEmptyBoard(cfg.rows, cfg.cols));

    const sysMsg: ChatMessage = {
      id: generateId("chat"),
      senderId: "system",
      senderName: "System",
      senderColor: "#10b981",
      text: `Room ${code} created. Share the invite link for 8+ players!`,
      timestamp: Date.now(),
      system: true,
    };
    setChat([sysMsg]);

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
        console.error("PeerJS host error:", err);
        setConnStatus("error");
        setConnError("WebRTC signaling error. Local tabs still work.");
      });
    } catch {
      setConnStatus("error");
      setConnError("Could not initialize WebRTC.");
    }
  };

  // Join an existing room (Guest)
  const joinRoom = async (codeOverride?: string) => {
    const cleanCode = (codeOverride ?? joinCode).trim().toUpperCase();
    if (cleanCode.length < 4) {
      setConnError("Enter a valid 6-character room code.");
      return;
    }
    const cleanName = nickname.trim() || `Player${Math.floor(Math.random() * 90 + 10)}`;
    localStorage.setItem("msmp_nickname", cleanName);

    setConnStatus("connecting");
    setConnError(null);
    setRoomCode(cleanCode);
    roomCodeRef.current = cleanCode;
    setIsHost(false);
    isHostRef.current = false;
    setInRoom(true);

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
          setConnError("Host disconnected.");
        });

        conn.on("error", () => {
          setConnStatus("error");
          setConnError("Failed to connect to room host.");
        });
      });

      peer.on("error", (err) => {
        console.error("PeerJS guest error:", err);
        setConnStatus("error");
        setConnError("Room not found or WebRTC unavailable.");
      });
    } catch {
      setConnStatus("error");
      setConnError("Could not initialize WebRTC.");
    }
  };

  // Host starts or restarts a match
  const startMatch = useCallback(() => {
    if (!isHostRef.current) return;
    const cfg = DIFFICULTIES[settingsRef.current.difficulty];
    const startRow = Math.floor(Math.random() * cfg.rows);
    const startCol = Math.floor(Math.random() * cfg.cols);
    const newMatch: MatchConfig = {
      seed: generateId("seed"),
      difficulty: settingsRef.current.difficulty,
      mode: settingsRef.current.mode,
      startRow,
      startCol,
      startedAt: Date.now(),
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
  }, [initRaceBoardForMatch, syncHostState]);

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
    }
    syncHostState();
  };

  // Race mode local move handlers
  const handleRaceReveal = (row: number, col: number, isChord = false) => {
    if (phase !== "playing" || localStatus === "won" || localStatus === "lost") {
      return;
    }
    let currentBoard = board;
    if (!raceInitialized && match) {
      currentBoard = populateMines(
        createEmptyBoard(
          DIFFICULTIES[match.difficulty].rows,
          DIFFICULTIES[match.difficulty].cols
        ),
        DIFFICULTIES[match.difficulty].mines,
        match.seed,
        match.startRow,
        match.startCol
      );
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
      threeBvPerSec = Number((board3BV / secs).toFixed(2));
    } else if (res.revealedCount > 0) {
      if (isChord) sound.playChord();
      else sound.playReveal();
    }

    if (isHostRef.current) {
      handleWireMessage({
        msgId: generateId("m"),
        type: "race_progress",
        playerId: myIdRef.current,
        progress: pct,
        revealedCount: stats.revealedSafe,
        flagsCount: stats.flagsPlaced,
        status: nextStatus,
        finishTimeMs,
        threeBvPerSec,
      });
    } else {
      sendToHost({
        msgId: generateId("m"),
        type: "race_progress",
        playerId: myIdRef.current,
        progress: pct,
        revealedCount: stats.revealedSafe,
        flagsCount: stats.flagsPlaced,
        status: nextStatus,
        finishTimeMs,
        threeBvPerSec,
      });
    }
  };

  const handleRaceFlag = (row: number, col: number) => {
    if (phase !== "playing" || localStatus === "won" || localStatus === "lost") {
      return;
    }
    const res = toggleFlag(board, row, col, myIdRef.current);
    setBoard(res.board);
    if (res.flagged) sound.playFlag();
    else sound.playUnflag();

    const stats = countBoardStats(res.board);
    const pct =
      stats.totalSafe > 0
        ? Math.round((stats.revealedSafe / stats.totalSafe) * 100)
        : 0;

    const msg: WireMessage = {
      msgId: generateId("m"),
      type: "race_progress",
      playerId: myIdRef.current,
      progress: pct,
      revealedCount: stats.revealedSafe,
      flagsCount: stats.flagsPlaced,
      status: localStatus === "idle" ? "playing" : localStatus,
      finishTimeMs: null,
      threeBvPerSec: null,
    };
    if (isHostRef.current) handleWireMessage(msg);
    else sendToHost(msg);
  };

  // Unified board action callbacks
  const onCellReveal = (row: number, col: number) => {
    if (settings.mode === "coop") {
      const msg: WireMessage = {
        msgId: generateId("m"),
        type: "coop_action",
        playerId: myIdRef.current,
        action: "reveal",
        row,
        col,
      };
      sound.playReveal();
      if (isHostRef.current) handleWireMessage(msg);
      else sendToHost(msg);
    } else {
      handleRaceReveal(row, col, false);
    }
  };

  const onCellChord = (row: number, col: number) => {
    if (settings.mode === "coop") {
      const msg: WireMessage = {
        msgId: generateId("m"),
        type: "coop_action",
        playerId: myIdRef.current,
        action: "chord",
        row,
        col,
      };
      sound.playChord();
      if (isHostRef.current) handleWireMessage(msg);
      else sendToHost(msg);
    } else {
      handleRaceReveal(row, col, true);
    }
  };

  const onCellFlag = (row: number, col: number) => {
    if (settings.mode === "coop") {
      const msg: WireMessage = {
        msgId: generateId("m"),
        type: "coop_action",
        playerId: myIdRef.current,
        action: "flag",
        row,
        col,
      };
      sound.playFlag();
      if (isHostRef.current) handleWireMessage(msg);
      else sendToHost(msg);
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
    const me = players.find((p) => p.id === myIdRef.current);
    const chatMsg: ChatMessage = {
      id: generateId("chat"),
      senderId: myIdRef.current,
      senderName: me?.name || nickname || "Player",
      senderColor: me?.color || "#3b82f6",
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

  const copyInviteLink = () => {
    if (typeof window === "undefined") return;
    const url = `${window.location.origin}/?room=${roomCode}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    });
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

  // Sort leaderboard: won (by fastest finishTimeMs), then playing (by highest progress), then lost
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

  // ---------------- LOBBY ENTRY SCREEN (MULTIPLAYER ONLY) ----------------
  if (!inRoom) {
    return (
      <div
        className={`min-h-screen flex flex-col items-center justify-center p-4 transition-colors ${
          theme === "dark"
            ? "bg-[#1b2025] text-slate-100"
            : "bg-[#e5e7eb] text-slate-900"
        }`}
      >
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-5 items-start">
          <div
            className={`w-full rounded-xl border p-6 sm:p-8 shadow-2xl ${
              theme === "dark"
                ? "bg-[#242a31] border-[#38414b]"
                : "bg-white border-slate-300"
            }`}
          >
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-2xl">
                💣
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
                  Minesweeper Multiplayer
                </h1>
                <p className="text-xs sm:text-sm opacity-75">
                  Classic Minesweeper.online rules · 8–16 Player Rooms
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="p-2 rounded-lg border border-current/15 hover:bg-current/10 transition"
              title="Toggle Dark / Light Theme"
            >
              {theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}
            </button>
          </div>

          <div className="space-y-5">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider opacity-75 mb-1.5">
                Your Nickname
              </label>
              <input
                type="text"
                maxLength={18}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                placeholder="e.g. rohith24576 or Sreeram5678"
                className={`w-full px-3.5 py-2.5 rounded-lg border text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                  theme === "dark"
                    ? "bg-[#1a1f24] border-[#3a434d] text-white"
                    : "bg-slate-50 border-slate-300 text-slate-900"
                }`}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Create Room Card */}
              <div
                className={`rounded-lg border p-4 flex flex-col justify-between ${
                  theme === "dark"
                    ? "bg-[#1e2329] border-[#363f48]"
                    : "bg-slate-50 border-slate-200"
                }`}
              >
                <div>
                  <h2 className="font-bold text-sm mb-3 flex items-center gap-2">
                    <Crown size={16} className="text-amber-400" />
                    Create Room (Up to 16)
                  </h2>

                  <div className="space-y-2.5 mb-4">
                    <div>
                      <span className="text-[11px] uppercase font-semibold opacity-70 block mb-1">
                        Difficulty
                      </span>
                      <div className="grid grid-cols-3 gap-1">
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
                              className={`py-1.5 px-1 rounded text-xs font-semibold transition ${
                                settings.difficulty === d
                                  ? "bg-emerald-600 text-white"
                                  : "bg-current/5 hover:bg-current/10"
                              }`}
                            >
                              {DIFFICULTIES[d].shortLabel}
                            </button>
                          )
                        )}
                      </div>
                      <p className="text-[11px] opacity-65 mt-1">
                        {DIFFICULTIES[settings.difficulty].cols}×
                        {DIFFICULTIES[settings.difficulty].rows} ·{" "}
                        {DIFFICULTIES[settings.difficulty].mines} mines
                      </p>
                    </div>

                    <div>
                      <span className="text-[11px] uppercase font-semibold opacity-70 block mb-1">
                        Multiplayer Mode
                      </span>
                      <div className="grid grid-cols-2 gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setSettings((s) => {
                              const next = { ...s, mode: "race" as const };
                              settingsRef.current = next;
                              return next;
                            })
                          }
                          className={`py-1.5 px-2 rounded text-xs font-semibold transition ${
                            settings.mode === "race"
                              ? "bg-blue-600 text-white"
                              : "bg-current/5 hover:bg-current/10"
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
                          className={`py-1.5 px-2 rounded text-xs font-semibold transition ${
                            settings.mode === "coop"
                              ? "bg-blue-600 text-white"
                              : "bg-current/5 hover:bg-current/10"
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
                  onClick={createRoom}
                  className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow"
                >
                  <Play size={16} />
                  Create Multiplayer Room
                </button>
              </div>

              {/* Join Room Card */}
              <div
                className={`rounded-lg border p-4 flex flex-col justify-between ${
                  theme === "dark"
                    ? "bg-[#1e2329] border-[#363f48]"
                    : "bg-slate-50 border-slate-200"
                }`}
              >
                <div>
                  <h2 className="font-bold text-sm mb-3 flex items-center gap-2">
                    <Users size={16} className="text-sky-400" />
                    Join Existing Room
                  </h2>
                  <p className="text-xs opacity-75 mb-3">
                    Enter the 6-character room code shared by the host, or open their invite link directly.
                  </p>
                  <input
                    type="text"
                    maxLength={6}
                    value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                    placeholder="ROOM CODE (e.g. MS7K4P)"
                    className={`w-full px-3 py-2.5 rounded-lg border text-center font-mono text-base font-bold tracking-widest uppercase focus:outline-none focus:ring-2 focus:ring-sky-500 mb-3 ${
                      theme === "dark"
                        ? "bg-[#14181c] border-[#3a434d] text-white"
                        : "bg-white border-slate-300 text-slate-900"
                    }`}
                  />
                </div>

                <button
                  type="button"
                  onClick={() => joinRoom()}
                  className="w-full py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold text-sm transition flex items-center justify-center gap-2 shadow"
                >
                  <Wifi size={16} />
                  Join Room
                </button>
              </div>
            </div>

            {connError && (
              <div className="p-3 rounded-lg bg-red-500/15 border border-red-500/30 text-red-400 text-xs font-medium">
                {connError}
              </div>
            )}

            <div className="text-[11px] opacity-65 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-current/10">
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
            onProfileName={(name) => {
              if (!nickname.trim()) setNickname(name);
            }}
          />
        </div>
      </div>
    );
  }

  // ---------------- MULTIPLAYER ARENA ----------------
  return (
    <div
      className={`min-h-screen flex flex-col transition-colors ${
        theme === "dark"
          ? "bg-[#1b2025] text-slate-100"
          : "bg-[#dcdcdc] text-slate-900"
      }`}
    >
      {/* Top Navbar */}
      <header
        className={`border-b px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 ${
          theme === "dark"
            ? "bg-[#232930] border-[#343d46]"
            : "bg-[#c8c8c8] border-[#9a9a9a]"
        }`}
      >
        <div className="flex items-center gap-3">
          <span className="text-xl">💣</span>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-sm sm:text-base">
                Minesweeper.Online MP
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-mono text-xs font-bold border border-emerald-500/30">
                {roomCode}
              </span>
              <span
                className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-medium ${
                  connStatus === "connected"
                    ? "bg-emerald-500/15 text-emerald-400"
                    : connStatus === "connecting"
                      ? "bg-amber-500/15 text-amber-400"
                      : "bg-red-500/15 text-red-400"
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
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={copyInviteLink}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition"
          >
            {copiedLink ? <Check size={14} /> : <Copy size={14} />}
            {copiedLink ? "Copied Invite!" : "Copy Invite Link"}
          </button>

          <button
            type="button"
            onClick={() => setSoundOn((s) => !s)}
            className="p-1.5 rounded-lg border border-current/15 hover:bg-current/10 transition"
            title={soundOn ? "Mute sounds" : "Enable sounds"}
          >
            {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>

          <button
            type="button"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            className="p-1.5 rounded-lg border border-current/15 hover:bg-current/10 transition"
            title="Switch Light / Dark theme"
          >
            {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
          </button>

          <button
            type="button"
            onClick={leaveRoom}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-600/85 hover:bg-red-500 text-white text-xs font-bold transition"
          >
            <LogOut size={14} />
            Leave
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto p-3 sm:p-5 grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-5 items-start">
        {/* Left: Game Toolbar & Classic Board */}
        <section className="flex flex-col items-center w-full overflow-x-auto">
          {/* Toolbar */}
          <div
            className={`w-full max-w-4xl mb-4 p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 ${
              theme === "dark"
                ? "bg-[#242a31] border-[#363f48]"
                : "bg-[#d0d0d0] border-[#999]"
            }`}
          >
            {/* Difficulty pills */}
            <div className="flex items-center gap-1">
              {(["easy", "intermediate", "expert"] as DifficultyKey[]).map(
                (d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={!isHost || phase === "playing"}
                    onClick={() => changeSettings({ difficulty: d })}
                    className={`px-2.5 py-1 rounded text-xs font-bold transition ${
                      settings.difficulty === d
                        ? "bg-emerald-600 text-white"
                        : "hover:bg-current/10 disabled:opacity-50"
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
                className={`px-2.5 py-1 rounded text-xs font-bold transition ${
                  settings.mode === "race"
                    ? "bg-blue-600 text-white"
                    : "hover:bg-current/10 disabled:opacity-50"
                }`}
              >
                Race (Same Seed)
              </button>
              <button
                type="button"
                disabled={!isHost || phase === "playing"}
                onClick={() => changeSettings({ mode: "coop" })}
                className={`px-2.5 py-1 rounded text-xs font-bold transition ${
                  settings.mode === "coop"
                    ? "bg-blue-600 text-white"
                    : "hover:bg-current/10 disabled:opacity-50"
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
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-bold border transition ${
                  flagMode
                    ? "bg-red-600 text-white border-red-500"
                    : "border-current/20 hover:bg-current/10"
                }`}
                title="Toggle Flag Mode (for touchscreens/trackpads)"
              >
                <Flag size={13} />
                {flagMode ? "Flag ON" : "Flag"}
              </button>

              <div className="flex items-center gap-1.5 text-xs">
                <ZoomIn size={14} className="opacity-70" />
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

          {/* Stun / Status Banner */}
          {phase === "lobby" && (
            <div className="mb-3 px-4 py-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs sm:text-sm font-semibold flex items-center gap-2">
              <Users size={16} />
              {isHost
                ? `Waiting in lobby (${players.length}/${MAX_PLAYERS} players). Click "Start Match" when ready!`
                : `Waiting for Host to start the match (${players.length}/${MAX_PLAYERS} players)...`}
            </div>
          )}

          {isStunned && (
            <div className="mb-3 px-4 py-2 rounded-lg bg-red-500/20 border border-red-500/40 text-red-300 text-xs sm:text-sm font-bold flex items-center gap-2 animate-pulse">
              <Zap size={16} />
              Mine Hit! Stunned for {stunRemaining}s...
            </div>
          )}

          {phase === "finished" && (
            <div className="mb-3 px-4 py-2 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs sm:text-sm font-bold flex items-center gap-2">
              <Trophy size={16} />
              {settings.mode === "coop"
                ? `Team cleared the board in ${elapsedSec}s!`
                : `Round finished! Top player: ${sortedPlayers[0]?.name ?? "-"}`}
            </div>
          )}

          {/* Classic Minesweeper.Online Frame */}
          <div
            className={`inline-block p-3 rounded-sm border-[3px] shadow-2xl ${
              theme === "dark"
                ? "bg-[#384048] border-t-[#5c6773] border-l-[#5c6773] border-b-[#1d2227] border-r-[#1d2227]"
                : "bg-[#c0c0c0] border-t-[#ffffff] border-l-[#ffffff] border-b-[#7b7b7b] border-r-[#7b7b7b]"
            }`}
          >
            {/* Board Top Header (.top-area) */}
            <div
              className={`flex items-center justify-between px-2.5 py-2 mb-2.5 border-[3px] ${
                theme === "dark"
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
                onClick={() => {
                  if (isHost) startMatch();
                }}
                title={
                  isHost
                    ? "Start / Restart Match"
                    : "Only the Host can start a new round"
                }
                className={`w-10 h-10 flex items-center justify-center text-2xl rounded-sm border-2 active:translate-y-px transition ${
                  theme === "dark"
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
              startHint={
                settings.mode === "race" &&
                phase === "playing" &&
                localStatus === "idle" &&
                match
                  ? { row: match.startRow, col: match.startCol }
                  : null
              }
              remoteCursors={remoteCursors}
              playerColors={playerColorsMap}
              onReveal={onCellReveal}
              onFlag={onCellFlag}
              onChord={onCellChord}
              onCursorMove={onCursorMove}
              onPressChange={setIsPressingCell}
            />
          </div>

          {/* Host Start / New Round Button */}
          {isHost && (
            <div className="mt-4 flex items-center gap-3">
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

        {/* Right: 8-16 Player Leaderboard & Live Chat */}
        <aside className="w-full space-y-4">
          {/* Players Roster */}
          <div
            className={`rounded-xl border p-4 ${
              theme === "dark"
                ? "bg-[#232930] border-[#343d46]"
                : "bg-white border-slate-300"
            }`}
          >
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-bold text-sm flex items-center gap-2">
                <Users size={16} className="text-emerald-400" />
                Players ({players.length} / {MAX_PLAYERS})
              </h2>
              <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-400 font-semibold">
                8+ Player Room
              </span>
            </div>

            <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
              {sortedPlayers.map((p, idx) => (
                <div
                  key={p.id}
                  className={`p-2.5 rounded-lg border text-xs ${
                    theme === "dark"
                      ? "bg-[#1b2025] border-[#2e363f]"
                      : "bg-slate-50 border-slate-200"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-[11px] opacity-60 w-4">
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
                        <Crown size={12} className="text-amber-400 shrink-0" />
                      )}
                    </div>

                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                        p.status === "won"
                          ? "bg-emerald-500/20 text-emerald-400"
                          : p.status === "lost"
                            ? "bg-red-500/20 text-red-400"
                            : p.status === "stunned"
                              ? "bg-amber-500/20 text-amber-400"
                              : "bg-sky-500/15 text-sky-400"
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

                  {/* Progress Bar */}
                  <div className="w-full h-1.5 rounded-full bg-current/10 overflow-hidden">
                    <div
                      className="h-full transition-all duration-200"
                      style={{
                        width: `${p.progress}%`,
                        backgroundColor: p.color,
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between text-[10px] opacity-65 mt-1">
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

          {/* Friends & Quick Invites */}
          <FriendsPanel
            theme={theme}
            currentRoom={{
              roomCode,
              difficulty: settings.difficulty,
              mode: settings.mode,
              playerCount: players.length,
            }}
            onJoinRoomCode={(code) => {
              leaveRoom();
              setJoinCode(code);
              void joinRoom(code);
            }}
          />

          {/* Room Chat */}
          <div
            className={`rounded-xl border p-4 flex flex-col h-[280px] ${
              theme === "dark"
                ? "bg-[#232930] border-[#343d46]"
                : "bg-white border-slate-300"
            }`}
          >
            <h2 className="font-bold text-sm mb-2">Room Chat & Feed</h2>
            <div className="flex-1 overflow-y-auto space-y-1.5 text-xs mb-2 pr-1">
              {chat.map((m) => (
                <div key={m.id} className={m.system ? "opacity-75 italic" : ""}>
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
              ))}
            </div>
            <form onSubmit={sendChat} className="flex gap-1.5">
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Say hi to the room..."
                className={`flex-1 px-2.5 py-1.5 rounded-lg border text-xs focus:outline-none focus:ring-1 focus:ring-emerald-500 ${
                  theme === "dark"
                    ? "bg-[#1b2025] border-[#343d46] text-white"
                    : "bg-slate-50 border-slate-300 text-slate-900"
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
        </aside>
      </main>
    </div>
  );
}
