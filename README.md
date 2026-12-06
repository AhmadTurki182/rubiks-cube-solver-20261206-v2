# rubiks-cube-solver-20261206-v2

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/AhmadTurki182/rubiks-cube-solver-20261206-v2/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/AhmadTurki182/rubiks-cube-solver-20261206-v2/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty. One program (`main.ts`, Node 22) answers a set of 10 scrambled cubes in a single run, writing one `solution.txt` per instance.

## Method

Herbert Kociemba's two-phase algorithm, implemented from scratch in a single self-contained file, with three additions over a plain two-phase solver:

- **Exact phase-1 pruning tables**: twist x flip, twist x slice and flip x slice, all built at run time by breadth-first search. The heuristic is the max of the three, a lower bound on the moves still needed in phase 1. Phase 2 uses corner-perm x slice-perm and edge-perm x slice-perm tables the same way.
- **Two-sided search**: every cube is also solved through its inverse (a solution of the inverse, read backwards with every move inverted, solves the cube) and the shorter answer is kept.
- **6-axis symmetry**: the cube is solved in all three UD-axis frames (identity, R-as-U, F-as-U), each in its normal and inverse form, by conjugating with a whole-cube rotation; a solution found in a rotated frame is mapped back to the original frame. The best of the six variants wins.
- **Premove tails**: when budget remains, a single premove is tried against the incumbent, looking for a strictly shorter total.
- **Deterministic by construction**: the search is budgeted by counted search nodes only (5,000,000 per cube), never by the clock, so two executions write byte-for-byte identical answers. Every candidate answer is replayed on the cube and verified solved before it is written.

Local grade on the practice set (`grade-local`, process driver): **710,629** points, 10/10 instances answered (average 18.9 moves), slowest execution 41.2 s of the 60 s wall budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `<input>/<id>/cube.txt` and writes `<output>/<id>/solution.txt` for every instance. It needs nothing installed and reads no network.

## Licence

MIT — see `LICENSE`.
