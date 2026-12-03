// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// One program answers a whole set of 10 nonograms in a single run:
//   node /bot/main.ts   (Node 22, no dependencies, no network)
// It reads /input/<id>/puzzle.txt for i001..i010 and writes
// /output/<id>/solution.txt, one line per row, '#' filled, '.' empty.
//
// Method, written from scratch for this entry:
//   1. Exact line solving. For every row and column, a forward/backward
//      dynamic program over the clue's blocks finds every cell that is
//      forced filled or forced empty in *all* placements consistent with
//      the clue and the cells already known. Propagation runs to a fixed
//      point, re-solving only lines one of whose cells changed.
//   2. Probing. Every unknown cell is tried both ways on a copy, and the
//      trial propagates from just that cell's row and column, so a trial
//      costs only the lines it actually moves. A value that contradicts
//      is ruled out (the other value, with everything its trial settled,
//      is adopted); the cells both trials agree on are kept; a trial
//      that solves is the answer. Probing runs at shallow search depths.
//   3. Depth-first search. The branch cell is the first unknown cell of
//      the line (row or column) with the fewest unknown cells; FILLED is
//      tried first (the planted grids run at ~50-66% density), and a
//      branch that contradicts forces the other value and the search
//      continues from there. The search is budgeted by *work* (line
//      solves), never by the wall clock, so two runs write identical
//      bytes. A puzzle that exhausts its budget is still answered with
//      its partial grid (unknowns as '.'), a valid-format answer.
//
// The solver is deterministic: no clock, no randomness, no environment
// reads. Budgets are pure functions of puzzle size and set order.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work is counted in line solves. The whole set shares one global work
// budget; each puzzle also has a per-puzzle cap so one hard puzzle cannot
// eat the set. The cap depends on size: puzzles up to 2,500 cells get
// room to finish (the 44x43 practice puzzle needs ~76k work, and a
// fresh 48x48 needed ~92k), while the 60-70 tier, where line solving
// settles almost nothing and the search tree is astronomic, gets a
// smaller cap so it fails fast instead of burning the wall: none of the
// 12 big puzzles in the practice and generated sets solved at 80k-300k
// work, and the kit's own probing search did not finish one at 5M work.
// (Calibrated locally: see HANDOFF.md.)
const GLOBAL_WORK_BUDGET = 560000;
const capFor = (puzzle) =>
  puzzle.width * puzzle.height <= 2500 ? 200000 : 40000;
// Probe only at the root and one level down. Probing is the most
// expensive step, so it is capped by depth and by the work budget.
const PROBE_MAX_DEPTH = 1;

// ---------------------------------------------------------------- puzzle

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (s) => (s.trim() === '0' ? [] : s.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) {
      row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    }
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------ line solver
//
// solve(line, L, clue, out): every cell the clue forces, given the cells
// already known in `line` (0 unknown, 1 filled, 2 empty). Writes the
// forced value of every cell into `out` (unknown where nothing is forced)
// and answers true, or false when no placement fits the clue at all.
//
// fwd[j][i]: the first j blocks fit inside the first i cells.
// bwd[j][i]: blocks j..k-1 fit inside cells [i, L).
// A cell can be empty when some split of the blocks fits around it, and
// can be filled when some block placement covers it; a difference array
// marks every cell some valid block placement covers.

class LineSolver {
  constructor(maxLen, maxBlocks) {
    this.fwd = new Uint8Array((maxBlocks + 1) * (maxLen + 1));
    this.bwd = new Uint8Array((maxBlocks + 1) * (maxLen + 2));
    this.emptyPref = new Int32Array(maxLen + 1);
    this.fillPref = new Int32Array(maxLen + 1);
    this.canEmpty = new Uint8Array(maxLen);
    this.fillMark = new Int32Array(maxLen + 1);
  }

  solve(line, L, clue, out) {
    const k = clue.length;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const eP = this.emptyPref;
    const fP = this.fillPref;
    const W1 = L + 1;
    const W2 = L + 2;
    eP[0] = 0;
    fP[0] = 0;
    for (let i = 0; i < L; i++) {
      eP[i + 1] = eP[i] + (line[i] === EMPTY ? 1 : 0);
      fP[i + 1] = fP[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a, b) => eP[b] - eP[a] === 0;
    const noFill = (a, b) => fP[b] - fP[a] === 0;

    // Forward pass: fwd[j * W1 + i].
    for (let i = 0; i <= L; i++) fwd[i] = noFill(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      fwd[base] = 0;
      for (let i = 1; i <= L; i++) {
        let ok = 0;
        if (fwd[base + i - 1] && line[i - 1] !== FILLED) {
          ok = 1; // cell i-1 empty, first j blocks fit before it
        } else {
          const s = i - len; // block j-1 ends exactly at i
          if (s >= 0 && noEmpty(s, i)) {
            if (j === 1) ok = fwd[s] ? 1 : 0;
            else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
          }
        }
        fwd[base + i] = ok;
      }
    }
    if (!fwd[k * W1 + L]) return false;

    // Backward pass: bwd[j * W2 + i].
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFill(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      bwd[base + L] = 0;
      for (let i = L - 1; i >= 0; i--) {
        let ok = 0;
        if (line[i] !== FILLED && bwd[base + i + 1]) {
          ok = 1; // cell i empty, blocks j.. fit after it
        } else {
          const e = i + len; // block j starts exactly at i
          if (e <= L && noEmpty(i, e)) {
            if (j === k - 1) ok = bwd[k * W2 + e] ? 1 : 0;
            else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
          }
        }
        bwd[base + i] = ok;
      }
    }

    // Which cells can be empty: some split of the blocks fits around them.
    const canEmpty = this.canEmpty;
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) {
        canEmpty[c] = 0;
        continue;
      }
      let e = 0;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] && bwd[j * W2 + c + 1]) {
          e = 1;
          break;
        }
      }
      canEmpty[c] = e;
    }

    // Which cells can be filled: some valid block placement covers them.
    const fillMark = this.fillMark;
    for (let i = 0; i <= L; i++) fillMark[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left = j === 0
          ? fwd[s] === 1
          : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1
          ? bwd[k * W2 + e] === 1
          : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }
}

// ------------------------------------------------------------ propagation

// Line-solve every dirty row and column until nothing moves.
// ctx = { work, budget }: each solveLine call spends 1 work; past the
// budget the status is 'stuck'. Answers 'solved' | 'stuck' | 'contradiction'.
function propagate(puzzle, grid, ls, ctx, dirtyRows, dirtyCols) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (;;) {
    let moved = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++ctx.work > ctx.budget) return 'stuck';
      if (!ls.solve(rowBuf, W, rows[y], rowOut)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++ctx.work > ctx.budget) return 'stuck';
      if (!ls.solve(colBuf, H, cols[x], colOut)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === UNKNOWN) return 'stuck';
  }
  return verify(puzzle, grid) ? 'solved' : 'contradiction';
}

// Whether a complete grid satisfies every clue.
function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  for (let y = 0; y < H; y++) {
    if (!lineMatches(grid, y * W, W, 1, rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    if (!lineMatches(grid, x, H, W, cols[x])) return false;
  }
  return true;
}

function lineMatches(grid, start, len, step, clue) {
  let run = 0;
  let j = 0;
  for (let i = 0; i < len; i++) {
    if (grid[start + i * step] === FILLED) {
      run++;
    } else if (run > 0) {
      if (j >= clue.length || clue[j] !== run) return false;
      j++;
      run = 0;
    }
  }
  if (run > 0) {
    if (j >= clue.length || clue[j] !== run) return false;
    j++;
  }
  return j === clue.length;
}

// ------------------------------------------------------------ branch cell

// The first unknown cell of the line (row or column) with the fewest
// unknown cells. Ties go to the earlier line, rows before columns. The
// scan stops early once a line with 1 or 2 unknowns is found: branching
// there is already near-optimal and the scan is the hot path.
function branchCell(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
      if (bestCount <= 2) return best;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
      if (bestCount <= 2) return best;
    }
  }
  return best;
}

// ---------------------------------------------------------------- probing

// One trial: `grid` (a copy) with one cell already set; propagate from
// just that cell's row and column, so a trial that moves nothing costs
// only two line solves. Answers like propagate.
function trial(puzzle, grid, ls, ctx, cell) {
  const { width: W, height: H } = puzzle;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  return propagate(puzzle, grid, ls, ctx, dr, dc);
}

// Try every unknown cell both ways. A value that contradicts is ruled
// out (the other trial's grid, with everything it settled, is adopted);
// the cells both trials agree on are kept; a trial that solves is the
// answer. A full pass that moves nothing ends probing. Answers like
// propagate; bounded by the work budget.
function probe(puzzle, grid, ls, ctx) {
  const { width: W, height: H } = puzzle;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (ctx.work >= ctx.budget) return 'stuck';
      const gA = grid.slice();
      gA[cell] = FILLED;
      const a = trial(puzzle, gA, ls, ctx, cell);
      if (a === 'solved') {
        grid.set(gA);
        return 'solved';
      }
      const gB = grid.slice();
      gB[cell] = EMPTY;
      const b = trial(puzzle, gB, ls, ctx, cell);
      if (b === 'solved') {
        grid.set(gB);
        return 'solved';
      }
      if (ctx.work >= ctx.budget) return 'stuck';
      if (a === 'contradiction' && b === 'contradiction') return 'contradiction';
      if (a === 'contradiction') {
        grid.set(gB); // EMPTY is forced; everything its trial settled too
        moved = true;
      } else if (b === 'contradiction') {
        grid.set(gA);
        moved = true;
      } else {
        let changed = false;
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && gA[i] !== UNKNOWN && gA[i] === gB[i]) {
            grid[i] = gA[i];
            changed = true;
          }
        }
        if (changed) {
          moved = true;
          const r = propagate(puzzle, grid, ls, ctx);
          if (r !== 'stuck') return r;
        }
      }
    }
  }
  return 'stuck';
}

// ------------------------------------------------------------------- search

// Depth-first search with propagation and shallow probing. A branch that
// contradicts forces the other value and the loop continues from there;
// a branch that runs out of budget stops the whole search ('stuck').
// Answers 'solved' | 'stuck' | 'contradiction'; on 'solved' grid holds
// the solution.
function dfs(puzzle, grid, ls, ctx, depth) {
  for (;;) {
    const r = propagate(puzzle, grid, ls, ctx);
    if (r !== 'stuck') return r;
    if (ctx.work >= ctx.budget) return 'stuck';
    if (depth <= PROBE_MAX_DEPTH) {
      const pr = probe(puzzle, grid, ls, ctx);
      if (pr !== 'stuck') return pr;
      if (ctx.work >= ctx.budget) return 'stuck';
    }
    const cell = branchCell(puzzle, grid);
    if (cell < 0) return 'contradiction';
    const g = grid.slice();
    g[cell] = FILLED;
    const s = dfs(puzzle, g, ls, ctx, depth + 1);
    if (s === 'solved') {
      grid.set(g);
      return 'solved';
    }
    if (s === 'stuck') return 'stuck';
    grid[cell] = EMPTY; // FILLED contradicts: force EMPTY and continue here
  }
}

// ------------------------------------------------------------------- driver

function solveOne(puzzle, ls, budget) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const ctx = { work: 0, budget };
  const status = dfs(puzzle, grid, ls, ctx, 0);
  return { grid, status, work: ctx.work };
}

function main() {
  const ids = readdirSync(INPUT_DIR).sort();
  const puzzles = ids.map((id) => ({
    id,
    puzzle: parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8')),
  }));
  // Smallest first: cheap wins bank work for the big puzzles, and the
  // order is a pure function of the inputs, so runs stay identical.
  puzzles.sort(
    (a, b) =>
      a.puzzle.width * a.puzzle.height - b.puzzle.width * b.puzzle.height ||
      (a.id < b.id ? -1 : 1),
  );
  let maxLen = 0;
  let maxBlocks = 0;
  for (const { puzzle } of puzzles) {
    maxLen = Math.max(maxLen, puzzle.width, puzzle.height);
    for (const c of [...puzzle.rows, ...puzzle.cols]) {
      maxBlocks = Math.max(maxBlocks, c.length);
    }
  }
  const ls = new LineSolver(maxLen, maxBlocks);
  let remaining = GLOBAL_WORK_BUDGET;
  for (const { id, puzzle } of puzzles) {
    const budget = Math.min(capFor(puzzle), remaining);
    const { grid, work } = solveOne(puzzle, ls, budget);
    remaining = Math.max(0, remaining - work);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

main();
