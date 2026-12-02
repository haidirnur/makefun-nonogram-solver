// Nonogram solver — written from scratch for the make.fun
// "Build the best nonogram solver, 2 December 2026" bounty.
//
// Approach: exact line solving by dynamic programming (for every row and
// column, work out which cells are the same in every placement of its
// clue blocks that agrees with the cells already known), propagated to a
// fixed point, plus deterministic depth-first search over single cells
// when propagation stalls. Budgets are counted in search nodes, never
// read from the clock, so two runs write the same bytes.
//
// Usage: node main.ts — reads $MAKEFUN_INPUT_DIR (default /input),
// writes $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output).

import * as fs from "node:fs";
import * as path from "node:path";

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

type Puzzle = {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
};

// ---------------------------------------------------------------- parsing

function parsePuzzle(text: string): Puzzle {
  const lines = text.split("\n").map((s) => s.trim()).filter((s) => s.length > 0);
  const [width, height] = lines[0].split(/\s+/).map(Number);
  const clue = (s: string): number[] => (s === "0" ? [] : s.split(/\s+/).map(Number));
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let r = 0; r < height; r++) rows.push(clue(lines[1 + r]));
  for (let c = 0; c < width; c++) cols.push(clue(lines[1 + height + c]));
  return { width, height, rows, cols };
}

// ------------------------------------------------------------ line solving
//
// solveLine reads one line straight out of the grid (offset + i * stride)
// and writes, into `forced`, the value every consistent placement agrees
// on for each cell (UNKNOWN where placements disagree). Returns false
// when no placement of the blocks agrees with the known cells at all.
//
// Two tables, both O(n * k):
//   fwd[i][j] — the first j blocks fit inside cells [0..i)
//   bwd[i][j] — blocks j..k-1 fit inside cells [i..n)
// A cell p can be empty when some j splits the blocks around it
// (fwd[p][j] and bwd[p+1][j]); it can be filled when some block j covers
// it with a fitting prefix before it and suffix after it.

function solveLine(
  grid: Int8Array,
  off: number,
  stride: number,
  n: number,
  blocks: number[],
  forced: Int8Array,
): boolean {
  const k = blocks.length;
  const W = k + 1;
  // bad[i] = number of known-empty cells among the first i cells.
  const bad = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    bad[i + 1] = bad[i] + (grid[off + i * stride] === EMPTY ? 1 : 0);
  }
  const fillable = (a: number, b: number): boolean => bad[b] - bad[a] === 0;

  const fwd = new Uint8Array((n + 1) * W);
  fwd[0] = 1;
  for (let i = 1; i <= n; i++) {
    fwd[i * W] = fwd[(i - 1) * W] && grid[off + (i - 1) * stride] !== FILLED ? 1 : 0;
  }
  for (let j = 1; j <= k; j++) {
    const len = blocks[j - 1];
    for (let i = 0; i <= n; i++) {
      let ok = 0;
      if (i > 0 && grid[off + (i - 1) * stride] !== FILLED && fwd[(i - 1) * W + j]) ok = 1;
      if (!ok && i >= len && fillable(i - len, i)) {
        if (i - len === 0) {
          if (fwd[j - 1]) ok = 1;
        } else if (
          grid[off + (i - len - 1) * stride] !== FILLED &&
          fwd[(i - len - 1) * W + (j - 1)]
        ) {
          ok = 1;
        }
      }
      fwd[i * W + j] = ok;
    }
  }

  const bwd = new Uint8Array((n + 1) * W);
  bwd[n * W + k] = 1;
  for (let i = n - 1; i >= 0; i--) {
    bwd[i * W + k] = bwd[(i + 1) * W + k] && grid[off + i * stride] !== FILLED ? 1 : 0;
  }
  for (let j = k - 1; j >= 0; j--) {
    const len = blocks[j];
    for (let i = n; i >= 0; i--) {
      let ok = 0;
      if (i < n && grid[off + i * stride] !== FILLED && bwd[(i + 1) * W + j]) ok = 1;
      if (!ok && i + len <= n && fillable(i, i + len)) {
        if (i + len === n) {
          if (bwd[n * W + (j + 1)]) ok = 1;
        } else if (
          grid[off + (i + len) * stride] !== FILLED &&
          bwd[(i + len + 1) * W + (j + 1)]
        ) {
          ok = 1;
        }
      }
      bwd[i * W + j] = ok;
    }
  }

  if (!fwd[n * W + k]) return false;

  for (let p = 0; p < n; p++) {
    let canEmpty = false;
    for (let j = 0; j <= k; j++) {
      if (fwd[p * W + j] && bwd[(p + 1) * W + j]) {
        canEmpty = true;
        break;
      }
    }
    let canFill = false;
    if (grid[off + p * stride] !== EMPTY) {
      for (let j = 0; j < k && !canFill; j++) {
        const len = blocks[j];
        for (let t = 0; t < len; t++) {
          const s = p - t;
          const e = s + len - 1;
          if (s < 0 || e >= n) continue;
          if (!fillable(s, e + 1)) continue;
          const pre = s === 0 ? 0 : s - 1;
          const prefixOk =
            (s === 0 || grid[off + (s - 1) * stride] !== FILLED) &&
            fwd[pre * W + j] === 1;
          if (!prefixOk) continue;
          const post = e + 2 > n ? n : e + 2;
          const suffixOk =
            (e + 1 === n || grid[off + (e + 1) * stride] !== FILLED) &&
            bwd[post * W + (j + 1)] === 1;
          if (suffixOk) {
            canFill = true;
            break;
          }
        }
      }
    }
    if (!canEmpty && !canFill) return false;
    if (canFill && !canEmpty) forced[p] = FILLED;
    else if (canEmpty && !canFill) forced[p] = EMPTY;
    else forced[p] = UNKNOWN;
  }
  return true;
}

// ------------------------------------------------------- placement counting
//
// How many placements of one line's blocks agree with its known cells?
// Same recurrence as the forward table above, but counting (Float64 is
// exact for the small counts this is used for, and merely "huge" above
// them, which is all the branch choice needs to know). Used to pick the
// line with the fewest live options to branch on.

function countPlacements(
  grid: Int8Array,
  off: number,
  stride: number,
  n: number,
  blocks: number[],
): number {
  const k = blocks.length;
  const W = k + 1;
  const bad = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) {
    bad[i + 1] = bad[i] + (grid[off + i * stride] === EMPTY ? 1 : 0);
  }
  const fillable = (a: number, b: number): boolean => bad[b] - bad[a] === 0;
  const cnt = new Float64Array((n + 1) * W);
  cnt[0] = 1;
  for (let i = 1; i <= n; i++) {
    cnt[i * W] = grid[off + (i - 1) * stride] !== FILLED ? cnt[(i - 1) * W] : 0;
  }
  for (let j = 1; j <= k; j++) {
    const len = blocks[j - 1];
    for (let i = 0; i <= n; i++) {
      let v = 0;
      if (i > 0 && grid[off + (i - 1) * stride] !== FILLED) v += cnt[(i - 1) * W + j];
      if (i >= len && fillable(i - len, i)) {
        if (i - len === 0) {
          v += cnt[j - 1];
        } else if (grid[off + (i - len - 1) * stride] !== FILLED) {
          v += cnt[(i - len - 1) * W + (j - 1)];
        }
      }
      cnt[i * W + j] = v;
    }
  }
  return cnt[n * W + k];
}

// List the placements of one line's blocks that agree with its known
// cells, up to `limit` of them, each a full assignment of the line.
// Recursion walks the line left to right at a clean boundary (the cell
// before is empty or there is none): either leave the next cell empty
// or lay the next block down with its trailing separator.
function enumeratePlacements(
  grid: Int8Array,
  off: number,
  stride: number,
  n: number,
  blocks: number[],
  limit: number,
  out: Int8Array[],
): void {
  const cur = new Int8Array(n).fill(UNKNOWN);
  const known = (i: number): number => grid[off + i * stride];
  const rec = (pos: number, j: number): void => {
    if (out.length >= limit) return;
    if (j === blocks.length) {
      for (let i = pos; i < n; i++) {
        if (known(i) === FILLED) return;
        cur[i] = EMPTY;
      }
      out.push(cur.slice());
      return;
    }
    const len = blocks[j];
    if (pos < n && known(pos) !== FILLED) {
      cur[pos] = EMPTY;
      rec(pos + 1, j);
      if (out.length >= limit) return;
    }
    if (pos + len <= n) {
      let ok = true;
      for (let i = pos; i < pos + len; i++) {
        if (known(i) === EMPTY) {
          ok = false;
          break;
        }
      }
      if (ok && (pos + len === n || known(pos + len) !== FILLED)) {
        for (let i = pos; i < pos + len; i++) cur[i] = FILLED;
        if (pos + len < n) cur[pos + len] = EMPTY;
        rec(pos + len + 1, j + 1);
      }
    }
  };
  rec(0, 0);
}

// ------------------------------------------------------------ propagation

// Propagate forced cells until no line changes any more. `seeds` limits
// the first wave to the lines named (used after a branch, when the rest
// of the grid is already at a fixed point); null seeds every line.
function propagate(
  grid: Int8Array,
  puzzle: Puzzle,
  seeds: number[] | null,
): boolean {
  const { width, height, rows, cols } = puzzle;
  const total = height + width;
  const queue: number[] = [];
  const inQueue = new Uint8Array(total);
  const seedList = seeds ?? Array.from({ length: total }, (_, i) => i);
  for (const i of seedList) {
    if (!inQueue[i]) {
      queue.push(i);
      inQueue[i] = 1;
    }
  }
  const forced = new Int8Array(Math.max(width, height));
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    inQueue[id] = 0;
    const isRow = id < height;
    const idx = isRow ? id : id - height;
    const blocks = isRow ? rows[idx] : cols[idx];
    const n = isRow ? width : height;
    const off = isRow ? idx * width : idx;
    const stride = isRow ? 1 : width;
    if (!solveLine(grid, off, stride, n, blocks, forced)) return false;
    for (let c = 0; c < n; c++) {
      const v = forced[c];
      if (v === UNKNOWN) continue;
      const pos = off + c * stride;
      if (grid[pos] !== UNKNOWN) continue;
      grid[pos] = v;
      const cross = isRow ? height + c : c;
      if (!inQueue[cross]) {
        queue.push(cross);
        inQueue[cross] = 1;
      }
    }
  }
  return true;
}

// ------------------------------------------------------------------ search
//
// Branching is by whole line: among the lines that still have unknown
// cells, pick the one with the fewest consistent placements (counted,
// not enumerated) and try each of its placements in turn. A line with
// two or three live placements fixes dozens of cells per branch, so the
// tree stays shallow where single-cell guessing would explode. When
// every open line has too many placements to list, fall back to one
// cell: the first unknown cell of the most constrained line.
//
// Search nodes spent so far across the whole run; the only budget there
// is, counted in work, never in time. Reset per instance: an instance
// that has not cracked within its share is left to the fallback rather
// than eating the wall the other instances need.
let nodesLeft = 0;
const NODES_PER_INSTANCE = 600;

const LINE_BRANCH_CAP = 64;

type Branch =
  | { kind: "line"; isRow: boolean; idx: number; placements: Int8Array[] }
  | { kind: "cell"; cell: number };

function pickBranchCell(grid: Int8Array, puzzle: Puzzle): number {
  const { width, height } = puzzle;
  let bestPos = -1;
  let bestCount = Infinity;
  // Most constrained line wins: the row or column with the fewest
  // unknown cells left (more than zero). Ties go to the earliest line.
  for (let r = 0; r < height; r++) {
    let count = 0;
    let first = -1;
    for (let c = 0; c < width; c++) {
      if (grid[r * width + c] === UNKNOWN) {
        count++;
        if (first < 0) first = r * width + c;
      }
    }
    if (count > 0 && count < bestCount) {
      bestCount = count;
      bestPos = first;
    }
  }
  for (let c = 0; c < width; c++) {
    let count = 0;
    let first = -1;
    for (let r = 0; r < height; r++) {
      if (grid[r * width + c] === UNKNOWN) {
        count++;
        if (first < 0) first = r * width + c;
      }
    }
    if (count > 0 && count < bestCount) {
      bestCount = count;
      bestPos = first;
    }
  }
  return bestPos;
}

function chooseBranch(grid: Int8Array, puzzle: Puzzle): Branch | null {
  const { width, height, rows, cols } = puzzle;
  let bestIsRow = true;
  let bestIdx = -1;
  let bestCount = Infinity;
  // Counting a line's placements costs a DP pass, so only count lines
  // that are already nearly pinned down (few unknowns left); a line
  // with many unknowns open has far too many placements to branch on
  // anyway, and counting it would just burn the node budget.
  const COUNT_UNKNOWN_CAP = 20;
  for (let r = 0; r < height; r++) {
    let unknowns = 0;
    for (let c = 0; c < width; c++) {
      if (grid[r * width + c] === UNKNOWN) unknowns++;
    }
    if (unknowns === 0 || unknowns > COUNT_UNKNOWN_CAP) continue;
    const count = countPlacements(grid, r * width, 1, width, rows[r]);
    if (count > 1 && count < bestCount) {
      bestCount = count;
      bestIsRow = true;
      bestIdx = r;
    }
  }
  for (let c = 0; c < width; c++) {
    let unknowns = 0;
    for (let r = 0; r < height; r++) {
      if (grid[r * width + c] === UNKNOWN) unknowns++;
    }
    if (unknowns === 0 || unknowns > COUNT_UNKNOWN_CAP) continue;
    const count = countPlacements(grid, c, width, height, cols[c]);
    if (count > 1 && count < bestCount) {
      bestCount = count;
      bestIsRow = false;
      bestIdx = c;
    }
  }
  if (bestIdx >= 0 && bestCount <= LINE_BRANCH_CAP) {
    const placements: Int8Array[] = [];
    if (bestIsRow) {
      enumeratePlacements(grid, bestIdx * width, 1, width, rows[bestIdx], LINE_BRANCH_CAP, placements);
    } else {
      enumeratePlacements(grid, bestIdx, width, height, cols[bestIdx], LINE_BRANCH_CAP, placements);
    }
    if (placements.length >= 2) {
      return { kind: "line", isRow: bestIsRow, idx: bestIdx, placements };
    }
  }
  const cell = pickBranchCell(grid, puzzle);
  if (cell < 0) return null;
  return { kind: "cell", cell };
}

// Apply a line placement to a copy, returning the lines to re-seed:
// the branched line plus every crossing line of a cell it just set.
function applyLineBranch(
  copy: Int8Array,
  puzzle: Puzzle,
  branch: { isRow: boolean; idx: number },
  placement: Int8Array,
): number[] {
  const { width, height } = puzzle;
  const seeds: number[] = [];
  const seen = new Uint8Array(height + width);
  const add = (id: number): void => {
    if (!seen[id]) {
      seen[id] = 1;
      seeds.push(id);
    }
  };
  if (branch.isRow) {
    add(branch.idx);
    for (let c = 0; c < width; c++) {
      const pos = branch.idx * width + c;
      if (copy[pos] === UNKNOWN) {
        copy[pos] = placement[c];
        add(height + c);
      }
    }
  } else {
    add(height + branch.idx);
    for (let r = 0; r < height; r++) {
      const pos = r * width + branch.idx;
      if (copy[pos] === UNKNOWN) {
        copy[pos] = placement[r];
        add(r);
      }
    }
  }
  return seeds;
}

// `grid` is at a propagation fixed point on entry.
function solveRec(grid: Int8Array, puzzle: Puzzle): boolean {
  const branch = chooseBranch(grid, puzzle);
  if (branch === null) return true; // every cell known and consistent
  if (branch.kind === "line") {
    for (const placement of branch.placements) {
      if (nodesLeft <= 0) return false;
      nodesLeft--;
      const copy = grid.slice();
      const seeds = applyLineBranch(copy, puzzle, branch, placement);
      if (!propagate(copy, puzzle, seeds)) continue;
      if (solveRec(copy, puzzle)) {
        grid.set(copy);
        return true;
      }
    }
    return false;
  }
  if (nodesLeft <= 0) return false;
  nodesLeft--;
  // Filled first: planted densities run at or above one half.
  for (const v of [FILLED, EMPTY]) {
    const copy = grid.slice();
    copy[branch.cell] = v;
    const row = Math.floor(branch.cell / puzzle.width);
    const col = branch.cell % puzzle.width;
    if (!propagate(copy, puzzle, [row, puzzle.height + col])) continue;
    if (solveRec(copy, puzzle)) {
      grid.set(copy);
      return true;
    }
  }
  return false;
}

function solvePuzzle(puzzle: Puzzle): Int8Array {
  const { width, height } = puzzle;
  const grid = new Int8Array(width * height).fill(UNKNOWN);
  nodesLeft = NODES_PER_INSTANCE;
  if (propagate(grid, puzzle, null) && solveRec(grid, puzzle)) return grid;
  // Budget or search gave up: fall back to plain propagation and fill
  // whatever is left empty, so the instance is still answered in the
  // stated format (0 points, but answered).
  const best = new Int8Array(width * height).fill(UNKNOWN);
  propagate(best, puzzle, null);
  for (let i = 0; i < best.length; i++) {
    if (best[i] === UNKNOWN) best[i] = EMPTY;
  }
  return best;
}

// --------------------------------------------------------------------- main

function main(): void {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const ids = fs
    .readdirSync(inputDir)
    .filter((d) => fs.statSync(path.join(inputDir, d)).isDirectory())
    .sort();
  for (const id of ids) {
    const text = fs.readFileSync(path.join(inputDir, id, "puzzle.txt"), "utf8");
    const puzzle = parsePuzzle(text);
    const grid = solvePuzzle(puzzle);
    const outDir = path.join(outputDir, id);
    fs.mkdirSync(outDir, { recursive: true });
    const lines: string[] = [];
    for (let r = 0; r < puzzle.height; r++) {
      let row = "";
      for (let c = 0; c < puzzle.width; c++) {
        row += grid[r * puzzle.width + c] === FILLED ? "#" : ".";
      }
      lines.push(row);
    }
    fs.writeFileSync(path.join(outDir, "solution.txt"), lines.join("\n") + "\n", "utf8");
  }
}

main();
