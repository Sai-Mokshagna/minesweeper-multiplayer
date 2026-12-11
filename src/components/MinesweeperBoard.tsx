"use client";

import React, { useRef, useState } from "react";
import type { CellState } from "@/lib/minesweeper";
import type { PlayerInfo } from "@/lib/multiplayer";

interface MinesweeperBoardProps {
  board: CellState[][];
  theme: "dark" | "light";
  tileSize: number;
  disabled: boolean;
  flagMode: boolean;
  startHint?: { row: number; col: number } | null;
  remoteCursors?: PlayerInfo[];
  playerColors?: Record<string, string>;
  onReveal: (row: number, col: number) => void;
  onFlag: (row: number, col: number) => void;
  onChord: (row: number, col: number) => void;
  onCursorMove?: (cursor: { row: number; col: number } | null) => void;
  onPressChange?: (pressed: boolean) => void;
}

const LIGHT_NUM_COLORS: Record<number, string> = {
  1: "#0000ff",
  2: "#008000",
  3: "#ff0000",
  4: "#000080",
  5: "#800000",
  6: "#008080",
  7: "#000000",
  8: "#808080",
};

const DARK_NUM_COLORS: Record<number, string> = {
  1: "#60a5fa", // Sky blue
  2: "#4ade80", // Bright green
  3: "#fb7185", // Coral / light red
  4: "#e879f9", // Magenta
  5: "#fbbf24", // Gold / amber
  6: "#22d3ee", // Cyan
  7: "#9ca3af", // Medium gray
  8: "#f3f4f6", // Off-white
};

function FlagSvg({ size }: { size: number }) {
  const s = Math.max(12, Math.floor(size * 0.68));
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 3v18" stroke="#111827" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M4 21h9" stroke="#111827" strokeWidth="2.6" strokeLinecap="round" />
      <path d="M7 4l11 4.5L7 13V4z" fill="#ef4444" stroke="#b91c1c" strokeWidth="1" />
    </svg>
  );
}

function MineSvg({ size }: { size: number }) {
  const s = Math.max(12, Math.floor(size * 0.68));
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="5.5" fill="#111827" />
      <path
        d="M12 2v4M12 18v4M2 12h4M18 12h4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M19.07 4.93l-2.83 2.83M7.76 16.24l-2.83 2.83"
        stroke="#111827"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <circle cx="10" cy="10" r="1.6" fill="#ffffff" />
    </svg>
  );
}

export function MinesweeperBoard({
  board,
  theme,
  tileSize,
  disabled,
  flagMode,
  startHint,
  remoteCursors = [],
  playerColors = {},
  onReveal,
  onFlag,
  onChord,
  onCursorMove,
  onPressChange,
}: MinesweeperBoardProps) {
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggered = useRef(false);
  const [pressedCell, setPressedCell] = useState<string | null>(null);

  const rows = board.length;
  const cols = board[0]?.length ?? 0;

  // Map remote cursors by "r,c"
  const cursorMap = new Map<string, PlayerInfo[]>();
  for (const p of remoteCursors) {
    if (p.cursor) {
      const key = `${p.cursor.row},${p.cursor.col}`;
      const list = cursorMap.get(key) || [];
      list.push(p);
      cursorMap.set(key, list);
    }
  }

  const handlePointerDown = (
    e: React.PointerEvent,
    cell: CellState
  ) => {
    if (disabled) return;
    if (e.button === 0 && !cell.isRevealed && !cell.isFlagged) {
      setPressedCell(`${cell.row},${cell.col}`);
      onPressChange?.(true);
    }
    if (e.pointerType === "touch") {
      longPressTriggered.current = false;
      longPressTimer.current = setTimeout(() => {
        longPressTriggered.current = true;
        if (!cell.isRevealed) {
          onFlag(cell.row, cell.col);
        }
      }, 360);
    }
  };

  const clearPress = () => {
    setPressedCell(null);
    onPressChange?.(false);
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const handleClick = (e: React.MouseEvent, cell: CellState) => {
    if (disabled) return;
    if (longPressTriggered.current) {
      longPressTriggered.current = false;
      return;
    }
    if (e.button === 1) {
      e.preventDefault();
      if (cell.isRevealed) onChord(cell.row, cell.col);
      return;
    }
    if (cell.isRevealed) {
      if (cell.adjacentMines > 0) {
        onChord(cell.row, cell.col);
      }
      return;
    }
    if (flagMode) {
      onFlag(cell.row, cell.col);
    } else if (!cell.isFlagged) {
      onReveal(cell.row, cell.col);
    }
  };

  const handleContextMenu = (e: React.MouseEvent, cell: CellState) => {
    e.preventDefault();
    if (disabled) return;
    if (!cell.isRevealed) {
      onFlag(cell.row, cell.col);
    } else if (cell.adjacentMines > 0) {
      onChord(cell.row, cell.col);
    }
  };

  const numColors = theme === "dark" ? DARK_NUM_COLORS : LIGHT_NUM_COLORS;
  const fontSize = Math.max(12, Math.floor(tileSize * 0.62));

  return (
    <div
      className={`inline-block select-none border-[3px] ${
        theme === "dark"
          ? "border-t-[#1d2227] border-l-[#1d2227] border-b-[#5b6570] border-r-[#5b6570] bg-[#2a3036]"
          : "border-t-[#7b7b7b] border-l-[#7b7b7b] border-b-[#ffffff] border-r-[#ffffff] bg-[#bdbdbd]"
      }`}
      onMouseLeave={() => {
        clearPress();
        onCursorMove?.(null);
      }}
    >
      <div
        className="grid"
        style={{
          gridTemplateColumns: `repeat(${cols}, ${tileSize}px)`,
          gridTemplateRows: `repeat(${rows}, ${tileSize}px)`,
        }}
      >
        {board.map((row) =>
          row.map((cell) => {
            const key = `${cell.row},${cell.col}`;
            const isStartHint =
              startHint &&
              startHint.row === cell.row &&
              startHint.col === cell.col &&
              !cell.isRevealed;
            const isPressed = pressedCell === key;
            const cursorsHere = cursorMap.get(key);

            let cellStyle = "";
            if (cell.isRevealed) {
              if (cell.exploded) {
                cellStyle = "bg-[#ef4444] border border-[#991b1b]";
              } else if (theme === "dark") {
                cellStyle = "bg-[#2f363d] border-[0.5px] border-[#1f2429]";
              } else {
                cellStyle = "bg-[#c6c6c6] border-[0.5px] border-[#9a9a9a]";
              }
            } else if (isPressed) {
              cellStyle =
                theme === "dark"
                  ? "bg-[#353d45] border border-[#1f2429]"
                  : "bg-[#b8b8b8] border border-[#7b7b7b]";
            } else {
              cellStyle =
                theme === "dark"
                  ? "bg-[#46505a] border-2 border-t-[#64717e] border-l-[#64717e] border-b-[#252b31] border-r-[#252b31] hover:brightness-110"
                  : "bg-[#c0c0c0] border-2 border-t-[#ffffff] border-l-[#ffffff] border-b-[#7b7b7b] border-r-[#7b7b7b] hover:brightness-105";
            }

            const ownerColor = cell.flaggedBy
              ? playerColors[cell.flaggedBy]
              : undefined;

            return (
              <button
                key={key}
                type="button"
                aria-label={`Row ${cell.row + 1} Column ${cell.col + 1}`}
                onPointerDown={(e) => handlePointerDown(e, cell)}
                onPointerUp={clearPress}
                onPointerCancel={clearPress}
                onMouseEnter={() =>
                  onCursorMove?.({ row: cell.row, col: cell.col })
                }
                onClick={(e) => handleClick(e, cell)}
                onAuxClick={(e) => {
                  if (e.button === 1) handleClick(e, cell);
                }}
                onContextMenu={(e) => handleContextMenu(e, cell)}
                className={`relative flex items-center justify-center p-0 m-0 focus:outline-none transition-[filter] duration-75 ${cellStyle}`}
                style={{
                  width: `${tileSize}px`,
                  height: `${tileSize}px`,
                  fontSize: `${fontSize}px`,
                  lineHeight: 1,
                }}
              >
                {/* Unopened states */}
                {!cell.isRevealed && cell.isFlagged && (
                  <span className="relative flex items-center justify-center">
                    <FlagSvg size={tileSize} />
                    {cell.wrongFlag && (
                      <span className="absolute inset-0 flex items-center justify-center text-red-600 font-black text-lg leading-none">
                        ✕
                      </span>
                    )}
                    {ownerColor && (
                      <span
                        className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full border border-black/40"
                        style={{ backgroundColor: ownerColor }}
                      />
                    )}
                  </span>
                )}

                {!cell.isRevealed && !cell.isFlagged && isStartHint && (
                  <span
                    className="font-black text-emerald-400 drop-shadow"
                    style={{ fontSize: `${Math.max(12, fontSize - 1)}px` }}
                    title="Guaranteed Safe Start"
                  >
                    ✕
                  </span>
                )}

                {/* Revealed states */}
                {cell.isRevealed && cell.isMine && <MineSvg size={tileSize} />}

                {cell.isRevealed && !cell.isMine && cell.adjacentMines > 0 && (
                  <span
                    className="font-black select-none"
                    style={{ color: numColors[cell.adjacentMines] }}
                  >
                    {cell.adjacentMines}
                  </span>
                )}

                {/* Remote co-op cursors */}
                {cursorsHere && cursorsHere.length > 0 && (
                  <span
                    className="pointer-events-none absolute inset-0 z-20 ring-2 ring-inset"
                    style={{
                      boxShadow: `inset 0 0 0 2px ${cursorsHere[0].color}`,
                    }}
                  >
                    <span
                      className="absolute -top-4 left-0 px-1 py-0.5 text-[9px] font-bold text-white rounded whitespace-nowrap shadow"
                      style={{ backgroundColor: cursorsHere[0].color }}
                    >
                      {cursorsHere[0].name}
                    </span>
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
