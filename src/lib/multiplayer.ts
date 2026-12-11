import type { DataConnection } from "peerjs";
import type { CellState, DifficultyKey } from "./minesweeper";

export type MultiplayerMode = "race" | "coop";
export type RoomPhase = "lobby" | "playing" | "finished";
export type PlayerStatus = "lobby" | "playing" | "won" | "lost" | "stunned";

export const MAX_PLAYERS = 16;

export const PLAYER_COLORS = [
  "#3b82f6", // Blue
  "#ef4444", // Red
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#8b5cf6", // Violet
  "#ec4899", // Pink
  "#06b6d4", // Cyan
  "#f97316", // Orange
  "#84cc16", // Lime
  "#6366f1", // Indigo
  "#14b8a6", // Teal
  "#e11d48", // Rose
  "#0ea5e9", // Sky
  "#a855f7", // Purple
  "#eab308", // Yellow
  "#22c55e", // Green
];

export interface PlayerInfo {
  id: string;
  name: string;
  color: string;
  isHost: boolean;
  ready: boolean;
  status: PlayerStatus;
  progress: number; // 0-100
  revealedCount: number;
  flagsCount: number;
  minesHit: number;
  finishTimeMs: number | null;
  threeBvPerSec: number | null;
  cursor: { row: number; col: number } | null;
  stunUntil: number | null;
  joinedAt: number;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderColor: string;
  text: string;
  timestamp: number;
  system?: boolean;
}

export interface RoomSettings {
  difficulty: DifficultyKey;
  mode: MultiplayerMode;
}

export interface MatchConfig {
  seed: string;
  difficulty: DifficultyKey;
  mode: MultiplayerMode;
  startRow: number;
  startCol: number;
  startedAt: number;
}

export type WireMessage =
  | {
      msgId: string;
      type: "join";
      player: { id: string; name: string };
    }
  | {
      msgId: string;
      type: "room_full";
    }
  | {
      msgId: string;
      type: "state_sync";
      roomCode: string;
      hostId: string;
      settings: RoomSettings;
      phase: RoomPhase;
      players: PlayerInfo[];
      match: MatchConfig | null;
      coopBoard: CellState[][] | null;
      coopInitialized: boolean;
    }
  | {
      msgId: string;
      type: "player_ready";
      playerId: string;
      ready: boolean;
    }
  | {
      msgId: string;
      type: "race_progress";
      playerId: string;
      progress: number;
      revealedCount: number;
      flagsCount: number;
      status: PlayerStatus;
      finishTimeMs: number | null;
      threeBvPerSec: number | null;
    }
  | {
      msgId: string;
      type: "coop_action";
      playerId: string;
      action: "reveal" | "chord" | "flag";
      row: number;
      col: number;
    }
  | {
      msgId: string;
      type: "cursor";
      playerId: string;
      cursor: { row: number; col: number } | null;
    }
  | {
      msgId: string;
      type: "chat";
      message: ChatMessage;
    }
  | {
      msgId: string;
      type: "leave";
      playerId: string;
    };

export function generateRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function generateId(prefix = "p"): string {
  let id = "";
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    id = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  } else {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    while (id.length < 8) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
  }
  return `${prefix}-${id}`;
}

export function hostPeerId(roomCode: string): string {
  return `msmp-room-${roomCode.toUpperCase()}`;
}

export class Deduplicator {
  private seen = new Set<string>();
  private order: string[] = [];

  has(id: string): boolean {
    if (this.seen.has(id)) return true;
    this.seen.add(id);
    this.order.push(id);
    if (this.order.length > 600) {
      const oldest = this.order.shift();
      if (oldest) this.seen.delete(oldest);
    }
    return false;
  }
}

export function safeSend(conn: DataConnection, msg: WireMessage): void {
  try {
    if (conn.open) {
      conn.send(msg);
    }
  } catch {
    // Ignore closed connection errors
  }
}
