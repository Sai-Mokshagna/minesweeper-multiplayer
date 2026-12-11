export type DifficultyKey = "easy" | "intermediate" | "expert";

export interface DifficultyConfig {
  key: DifficultyKey;
  label: string;
  shortLabel: string;
  rows: number;
  cols: number;
  mines: number;
  min3bv: number;
}

export const DIFFICULTIES: Record<DifficultyKey, DifficultyConfig> = {
  easy: {
    key: "easy",
    label: "Easy (Beginner)",
    shortLabel: "Easy",
    rows: 9,
    cols: 9,
    mines: 10,
    min3bv: 5,
  },
  intermediate: {
    key: "intermediate",
    label: "Intermediate",
    shortLabel: "Medium",
    rows: 16,
    cols: 16,
    mines: 40,
    min3bv: 30,
  },
  expert: {
    key: "expert",
    label: "Expert",
    shortLabel: "Expert",
    rows: 16,
    cols: 30,
    mines: 99,
    min3bv: 100,
  },
};

export interface CellState {
  row: number;
  col: number;
  isMine: boolean;
  isRevealed: boolean;
  isFlagged: boolean;
  adjacentMines: number;
  exploded?: boolean;
  wrongFlag?: boolean;
  revealedBy?: string;
  flaggedBy?: string;
}

export type GameStatus = "idle" | "playing" | "won" | "lost";

/**
 * Deterministic PRNG (Mulberry32) from a string seed.
 */
export function createSeededRng(seedStr: string): () => number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createEmptyBoard(rows: number, cols: number): CellState[][] {
  const board: CellState[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: CellState[] = [];
    for (let c = 0; c < cols; c++) {
      row.push({
        row: r,
        col: c,
        isMine: false,
        isRevealed: false,
        isFlagged: false,
        adjacentMines: 0,
      });
    }
    board.push(row);
  }
  return board;
}

export function getNeighbors(
  rows: number,
  cols: number,
  r: number,
  c: number
): Array<[number, number]> {
  const result: Array<[number, number]> = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
        result.push([nr, nc]);
      }
    }
  }
  return result;
}

/**
 * Places mines deterministically using `seed`, guaranteeing `(safeRow, safeCol)`
 * and its 3x3 neighborhood are mine-free when enough cells exist.
 */
export function populateMines(
  board: CellState[][],
  mineCount: number,
  seed: string,
  safeRow: number,
  safeCol: number,
  min3bv = 0
): CellState[][] {
  const rows = board.length;
  const cols = board[0]?.length ?? 0;
  if (rows === 0 || cols === 0) {
    return cloneBoard(board);
  }

  const safeSet = new Set<string>();
  const isSafeInBounds =
    safeRow >= 0 && safeRow < rows && safeCol >= 0 && safeCol < cols;
  const safeNeighbors = isSafeInBounds
    ? getNeighbors(rows, cols, safeRow, safeCol)
    : [];
  const safeZoneSize = (isSafeInBounds ? 1 : 0) + safeNeighbors.length;

  if (isSafeInBounds) {
    safeSet.add(`${safeRow},${safeCol}`);
    // Keep 3x3 safe zone around first click if total cells allow
    if (rows * cols - safeZoneSize >= mineCount) {
      for (const [nr, nc] of safeNeighbors) {
        safeSet.add(`${nr},${nc}`);
      }
    }
  }

  const baseCandidates: Array<[number, number]> = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!safeSet.has(`${r},${c}`)) {
        baseCandidates.push([r, c]);
      }
    }
  }

  const maxAttempts = min3bv > 0 ? 25 : 1;
  let bestBoard: CellState[][] | null = null;
  let best3bv = -1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const attemptSeed =
      attempt === 0
        ? `${seed}:${safeRow}:${safeCol}`
        : `${seed}:${safeRow}:${safeCol}:${attempt}`;
    const rng = createSeededRng(attemptSeed);
    const next = board.map((row) =>
      row.map((cell) => ({ ...cell, isMine: false, adjacentMines: 0 }))
    );
    const candidates = baseCandidates.slice();

    // Fisher-Yates shuffle
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
    }

    const actualMines = Math.min(mineCount, candidates.length);
    for (let i = 0; i < actualMines; i++) {
      const [mr, mc] = candidates[i];
      next[mr][mc].isMine = true;
    }

    // Compute adjacent mine counts
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (next[r][c].isMine) continue;
        let count = 0;
        for (const [nr, nc] of getNeighbors(rows, cols, r, c)) {
          if (next[nr][nc].isMine) count++;
        }
        next[r][c].adjacentMines = count;
      }
    }

    if (min3bv <= 0) {
      return next;
    }

    const score = calculate3BV(next);
    if (score > best3bv) {
      best3bv = score;
      bestBoard = next;
    }
    if (score >= min3bv) {
      return next;
    }
  }

  return bestBoard ?? cloneBoard(board);
}

export function cloneBoard(board: CellState[][]): CellState[][] {
  return board.map((row) => row.map((cell) => ({ ...cell })));
}

export interface RevealResult {
  board: CellState[][];
  hitMine: boolean;
  won: boolean;
  revealedCount: number;
}

/**
 * Flood-fill reveals starting from (row, col).
 */
export function revealCell(
  board: CellState[][],
  row: number,
  col: number,
  playerId?: string,
  endOnMine = true
): RevealResult {
  const rows = board.length;
  const cols = board[0]?.length ?? 0;
  const next = cloneBoard(board);
  if (rows === 0 || cols === 0) {
    return { board: next, hitMine: false, won: false, revealedCount: 0 };
  }
  const target = next[row]?.[col];

  if (!target || target.isRevealed || target.isFlagged) {
    return { board: next, hitMine: false, won: false, revealedCount: 0 };
  }

  if (target.isMine) {
    target.isRevealed = true;
    target.exploded = true;
    target.revealedBy = playerId;

    if (endOnMine) {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const cell = next[r][c];
          if (cell.isMine && !cell.isFlagged) {
            cell.isRevealed = true;
          } else if (!cell.isMine && cell.isFlagged) {
            cell.wrongFlag = true;
          }
        }
      }
    }
    return { board: next, hitMine: true, won: false, revealedCount: 0 };
  }

  let newlyRevealed = 0;
  const queue: Array<[number, number]> = [[row, col]];
  const visited = new Set<string>([`${row},${col}`]);

  while (queue.length > 0) {
    const [cr, cc] = queue.shift()!;
    const cell = next[cr][cc];
    if (cell.isRevealed || cell.isFlagged || cell.isMine) continue;

    cell.isRevealed = true;
    cell.revealedBy = playerId;
    newlyRevealed++;

    if (cell.adjacentMines === 0) {
      for (const [nr, nc] of getNeighbors(rows, cols, cr, cc)) {
        const key = `${nr},${nc}`;
        if (!visited.has(key) && !next[nr][nc].isRevealed && !next[nr][nc].isFlagged) {
          visited.add(key);
          queue.push([nr, nc]);
        }
      }
    }
  }

  const won = checkWin(next);
  if (won) {
    // Auto-flag remaining unflagged mines on win (standard polish)
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (next[r][c].isMine && !next[r][c].isFlagged) {
          next[r][c].isFlagged = true;
          next[r][c].flaggedBy = next[r][c].flaggedBy || "auto";
        }
      }
    }
  }

  return { board: next, hitMine: false, won, revealedCount: newlyRevealed };
}

/**
 * Chording: if an opened numbered cell has matching adjacent flags,
 * reveal all unflagged adjacent cells.
 */
export function chordCell(
  board: CellState[][],
  row: number,
  col: number,
  playerId?: string,
  endOnMine = true
): RevealResult {
  const rows = board.length;
  const cols = board[0]?.length ?? 0;
  if (rows === 0 || cols === 0) {
    return { board, hitMine: false, won: false, revealedCount: 0 };
  }
  const center = board[row]?.[col];

  if (!center || !center.isRevealed || center.adjacentMines === 0) {
    return { board, hitMine: false, won: false, revealedCount: 0 };
  }

  const neighbors = getNeighbors(rows, cols, row, col);
  let flagCount = 0;
  for (const [nr, nc] of neighbors) {
    if (board[nr][nc].isFlagged || (board[nr][nc].isMine && board[nr][nc].isRevealed)) {
      flagCount++;
    }
  }

  if (flagCount !== center.adjacentMines) {
    return { board, hitMine: false, won: false, revealedCount: 0 };
  }

  let current = cloneBoard(board);
  let anyHitMine = false;
  let totalRevealed = 0;

  for (const [nr, nc] of neighbors) {
    const neighbor = current[nr][nc];
    if (!neighbor.isRevealed && !neighbor.isFlagged) {
      const res = revealCell(current, nr, nc, playerId, endOnMine);
      current = res.board;
      totalRevealed += res.revealedCount;
      if (res.hitMine) {
        anyHitMine = true;
        if (endOnMine) {
          break;
        }
      }
    }
  }

  const won = endOnMine && anyHitMine ? false : checkWin(current);
  return { board: current, hitMine: anyHitMine, won, revealedCount: totalRevealed };
}

export function toggleFlag(
  board: CellState[][],
  row: number,
  col: number,
  playerId?: string
): { board: CellState[][]; flagged: boolean; changed: boolean } {
  const next = cloneBoard(board);
  const cell = next[row]?.[col];
  if (!cell || cell.isRevealed) {
    return { board: next, flagged: false, changed: false };
  }
  cell.isFlagged = !cell.isFlagged;
  cell.flaggedBy = cell.isFlagged ? playerId : undefined;
  return { board: next, flagged: cell.isFlagged, changed: true };
}

export function checkWin(board: CellState[][]): boolean {
  const rows = board.length;
  const cols = board[0]?.length ?? 0;
  if (rows === 0 || cols === 0) return false;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = board[r][c];
      if (!cell.isMine && !cell.isRevealed) {
        return false;
      }
    }
  }
  return true;
}

export function countBoardStats(board: CellState[][]): {
  totalSafe: number;
  revealedSafe: number;
  flagsPlaced: number;
  minesExploded: number;
} {
  let totalSafe = 0;
  let revealedSafe = 0;
  let flagsPlaced = 0;
  let minesExploded = 0;

  const rows = board.length;
  const cols = board[0]?.length ?? 0;
  if (rows === 0 || cols === 0) {
    return { totalSafe, revealedSafe, flagsPlaced, minesExploded };
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = board[r][c];
      if (cell.isFlagged) flagsPlaced++;
      if (cell.isMine) {
        if (cell.isRevealed) minesExploded++;
      } else {
        totalSafe++;
        if (cell.isRevealed) revealedSafe++;
      }
    }
  }

  return { totalSafe, revealedSafe, flagsPlaced, minesExploded };
}

/**
 * Computes Bechtel's Board Benchmark Value (3BV):
 * minimum number of left-clicks required to clear the board without flags.
 */
export function calculate3BV(board: CellState[][]): number {
  const rows = board.length;
  const cols = board[0]?.length ?? 0;
  if (rows === 0 || cols === 0) return 0;

  const visited = Array.from({ length: rows }, () => Array(cols).fill(false));
  let clicks = 0;

  // 1. Count zero-openings (connected components of 0s + their border numbers)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!board[r][c].isMine && board[r][c].adjacentMines === 0 && !visited[r][c]) {
        clicks++;
        const queue: Array<[number, number]> = [[r, c]];
        visited[r][c] = true;
        while (queue.length > 0) {
          const [cr, cc] = queue.shift()!;
          for (const [nr, nc] of getNeighbors(rows, cols, cr, cc)) {
            if (!visited[nr][nc] && !board[nr][nc].isMine) {
              visited[nr][nc] = true;
              if (board[nr][nc].adjacentMines === 0) {
                queue.push([nr, nc]);
              }
            }
          }
        }
      }
    }
  }

  // 2. Count remaining unvisited non-mine numbered cells
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!board[r][c].isMine && !visited[r][c]) {
        clicks++;
      }
    }
  }

  return clicks;
}
