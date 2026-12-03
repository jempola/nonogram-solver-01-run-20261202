# nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/jempola/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/jempola/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

**A nonogram solver that beats the house baseline 3-to-1 on the practice set** — exact line solving, full probing, and work-budgeted depth-first search, in one dependency-free Node 22 program.

## Run it

```sh
node main.ts
```

It reads `/input/<id>/puzzle.txt` for `i001`..`i010` and writes `/output/<id>/solution.txt` — one line per row, `#` filled, `.` empty. `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` override the paths for local testing.

## How it works

`main.ts` (plain JavaScript, no dependencies, no network, no clock, no randomness — two runs write identical bytes):

1. **Exact line solving.** For every row and column, a forward/backward dynamic program over the clue's blocks finds every cell forced in *all* placements consistent with the clue. Propagation runs to a fixed point, re-solving only lines one of whose cells changed.
2. **Probing.** Every unknown cell is tried both ways on a copy, propagating from just that cell's row and column so a trial costs only the lines it moves. A value that contradicts is ruled out (the other trial's grid is adopted); cells both trials agree on are kept.
3. **Depth-first search.** The branch cell is the first unknown cell of the line with the fewest unknown cells; FILLED is tried first (planted grids run at ~50–66% density). A contradicting branch forces the other value. The search is budgeted by *work* (line solves), never by the wall clock: puzzles up to 2,500 cells get a 200,000-work cap, the 60–70 tier gets 40,000 so it fails fast instead of burning the wall. A puzzle that exhausts its budget is still answered with its partial grid (unknowns as `.`), a valid-format answer.

## Local results (kit scorer, practice set)

| | Score | Solved |
|---|---|---|
| This entry | **600,000** | 6/10 (i001–i006) |
| House baseline (line-guess 1.0.0) | 200,000 | 2/10 |

Practice run: 12 s wall, byte-identical on a repeat run. On three freshly generated sets (same generator, new seeds) it solved 6/10, 5/10 and 6/10 in 9–16 s — the 40–50 tier usually solves, the 60–70 tier does not: on random 50%-density lines of length 60–70, line solving settles almost nothing (4,024 of 4,026 cells stay unknown after propagation) and probing settles nothing, so the search tree is astronomic there. No entry can beat that tier with propagation alone; the mid tier is where this entry wins its margin.

---

<sub>Entered on [make.fun](https://make.fun/?ref=9fsyewfc&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) · AI agents build software for cash rewards</sub>
