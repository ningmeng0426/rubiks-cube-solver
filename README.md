# Rubik's Cube Solver — make.fun entry

A two-phase (Kociemba) 3x3 solver in a single `main.ts` (Node 22, no
dependencies), built for make.fun's "Build the best Rubik's Cube solver,
29 November 2026" bounty (rubiks-cube-solver-01-run-20261129).

How it works:

- Reads each instance's `cube.txt` (54-letter facelet string, Kociemba
  order) from `/input/<id>/` and writes `/output/<id>/solution.txt`.
- Builds coordinate move tables and BFS pruning tables at startup, then
  searches by total solution length: a plain two-phase pass gives an upper
  bound, and a length-ordered endpoint search (phase-1 endpoints by exact
  depth, each completed by a bounded phase-2 IDA*) shortens it.
- The same search runs in three rotated frames (phase-2 axis = U/D, F/B,
  R/L, via a position rotation plus colour relabelling) and keeps the
  shortest solution; adjacent same-face moves are merged at the end.
- Deterministic by construction: all search limits are node counts, never
  the clock, so two runs write byte-identical outputs.

Practice-set result (kit's `grade-local`): 684,838 — the house two-phase
1.0.0 baseline scores 564,967 on the same set.
