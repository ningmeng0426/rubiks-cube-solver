// Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261129.
//
// A two-phase (Kociemba) solver written for this entry: coordinate move and
// pruning tables are built at startup, and the search iterates on the total
// solution length (shortest first, in the style of min2phase) instead of
// returning the first solution found, because the scoring rewards short
// solutions in the half-turn metric. The cubie move tables below are the
// standard cubejs ones (MIT, Copyright (c) 2013-2017 Petri Lehtinen,
// Copyright (c) 2018 Ludovic Fernandez; see NOTICE), the same conventions
// the competition's own cube model uses. Everything else is original code.
//
// Deterministic: the search is bounded by node counts, never by the clock,
// and reads nothing but /input. Two runs write byte-identical outputs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Move index m = face*3 + (0: quarter, 1: half, 2: counter-quarter), faces U R F D L B.
const MOVES: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [];
for (let f = 0; f < 6; f++) {
  let cur = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    cur = multiply(cur, BASIC[f]);
    MOVES.push(cur);
  }
}
function multiply(a: any, b: any) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const s = b.cp[i]; cp[i] = a.cp[s]; co[i] = (a.co[s] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const s = b.ep[i]; ep[i] = a.ep[s]; eo[i] = (a.eo[s] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let c = 0; c < 8; c++) {
    const fl = CORNER_FACELET[c];
    let ori = 0;
    for (let k = 0; k < 3; k++) if (s[fl[k]] === 'U' || s[fl[k]] === 'D') { ori = k; break; }
    const col1 = s[fl[ori]], col2 = s[fl[(ori + 1) % 3]], col3 = s[fl[(ori + 2) % 3]];
    const name = col1 + col2 + col3;
    cp[c] = CORNER_COLOR.indexOf(name);
    co[c] = ori;
  }
  for (let e = 0; e < 12; e++) {
    const fl = EDGE_FACELET[e];
    const name = s[fl[0]] + s[fl[1]];
    const idx = EDGE_COLOR.indexOf(name);
    if (idx >= 0) { ep[e] = idx; eo[e] = 0; }
    else { ep[e] = EDGE_COLOR.indexOf(name[1] + name[0]); eo[e] = 1; }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- coordinates
const Cnk: number[][] = [];
for (let n = 0; n <= 12; n++) { Cnk.push([]); for (let k = 0; k <= 12; k++) Cnk[n].push(k === 0 ? 1 : n === 0 ? 0 : Cnk[n - 1][k - 1] + Cnk[n - 1][k]); }
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistCoord(co: number[]) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipCoord(eo: number[]) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function sliceCoord(ep: number[]) {
  const qs: number[] = [];
  for (let j = 0; j < 12; j++) if (ep[j] >= 8) qs.push(11 - j);
  qs.sort((a, b) => b - a);
  return Cnk[qs[0]][4] + Cnk[qs[1]][3] + Cnk[qs[2]][2] + Cnk[qs[3]][1];
}
function permCoord(p: number[], n: number) {
  let c = 0;
  for (let i = 0; i < n - 1; i++) { let smaller = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++; c += smaller * FACT[n - 1 - i]; }
  return c;
}
function slicePermCoord(ep: number[]) {
  // positions 8..11 hold the slice edges once the cube is in the phase-2 subgroup
  return permCoord([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8], 4);
}
function setTwist(t: number) { const co = [0, 0, 0, 0, 0, 0, 0, 0]; let sum = 0; for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; } co[7] = (3 - (sum % 3)) % 3; return co; }
function setFlip(f: number) { const eo = new Array(12).fill(0); let sum = 0; for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; } eo[11] = sum % 2; return eo; }
function setSlice(coord: number) {
  // decode combinatorial number system into reversed positions q0>q1>q2>q3
  const qs: number[] = [];
  let rem = coord;
  for (let k = 4; k >= 1; k--) { let q = k - 1; while (Cnk[q + 1][k] <= rem) q++; qs.push(q); rem -= Cnk[q][k]; }
  const pos = qs.map((q) => 11 - q).sort((a, b) => a - b);
  const ep = new Array(12).fill(-1);
  pos.forEach((p, i) => { ep[p] = 8 + i; });
  let nxt = 0;
  for (let j = 0; j < 12; j++) if (ep[j] < 0) ep[j] = nxt++;
  return ep;
}
function setPerm(coord: number, n: number, base: number) {
  const p = new Array(n);
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  let rem = coord;
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const idx = (rem / f) | 0; rem -= idx * f; p[i] = base + avail.splice(idx, 1)[0]; }
  return p;
}

// move tables
const NTWIST = 2187, NFLIP = 2048, NSLICE = 495, NPERM = 40320, NSP = 24;
const twistMove = new Uint16Array(NTWIST * 18);
const flipMove = new Uint16Array(NFLIP * 18);
const sliceMove = new Uint16Array(NSLICE * 18);
const cornMove = new Uint32Array(NPERM * 10);
const edgeMove = new Uint32Array(NPERM * 10);
const slicePermMove = new Uint8Array(NSP * 10);
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2

function buildTables() {
  const idC = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let t = 0; t < NTWIST; t++) { const c = { ...idC, co: setTwist(t) }; for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistCoord(multiply(c, MOVES[m]).co); }
  for (let f = 0; f < NFLIP; f++) { const c = { ...idC, eo: setFlip(f) }; for (let m = 0; m < 18; m++) flipMove[f * 18 + m] = flipCoord(multiply(c, MOVES[m]).eo); }
  for (let s = 0; s < NSLICE; s++) { const c = { ...idC, ep: setSlice(s) }; for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceCoord(multiply(c, MOVES[m]).ep); }
  for (let p = 0; p < NPERM; p++) {
    const cc = { ...idC, cp: setPerm(p, 8, 0) };
    const ce = { ...idC, ep: setPerm(p, 8, 0).concat([8, 9, 10, 11]) };
    for (let k = 0; k < 10; k++) { const m = P2MOVES[k]; cornMove[p * 10 + k] = permCoord(multiply(cc, MOVES[m]).cp, 8); edgeMove[p * 10 + k] = permCoord(multiply(ce, MOVES[m]).ep.slice(0, 8), 8); }
  }
  for (let s = 0; s < NSP; s++) { const c = { ...idC, ep: [0, 1, 2, 3, 4, 5, 6, 7].concat(setPerm(s, 4, 8)) }; for (let k = 0; k < 10; k++) slicePermMove[s * 10 + k] = slicePermCoord(multiply(c, MOVES[P2MOVES[k]]).ep); }
}

// pruning tables (exact BFS distances of coordinate pairs)
function bfsPrune(nA: number, nB: number, moveA: Uint16Array | Uint32Array, moveB: Uint16Array | Uint8Array, moves: number[], strideA: number, strideB: number) {
  const dist = new Uint8Array(nA * nB).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(nA * nB);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0, b = cur % nB;
    const d = dist[cur] + 1;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const na = moveA[a * strideA + m], nb = moveB[b * strideB + m];
      const ni = na * nB + nb;
      if (dist[ni] === 255) { dist[ni] = d; queue[tail++] = ni; }
    }
  }
  return dist;
}
const ALLMOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
let pruneTS: Uint8Array, pruneFS: Uint8Array, pruneCS: Uint8Array, pruneES: Uint8Array;
function buildPruning() {
  pruneTS = bfsPrune(NTWIST, NSLICE, twistMove, sliceMove, ALLMOVES, 18, 18);
  pruneFS = bfsPrune(NFLIP, NSLICE, flipMove, sliceMove, ALLMOVES, 18, 18);
  // phase-2 tables are indexed by P2MOVES position; adapt: build move arrays in P2 order
  pruneCS = bfsPruneP2(NPERM, NSP, cornMove, slicePermMove);
  pruneES = bfsPruneP2(NPERM, NSP, edgeMove, slicePermMove);
}
function bfsPruneP2(nA: number, nB: number, moveA: Uint32Array, moveB: Uint8Array) {
  const dist = new Uint8Array(nA * nB).fill(255);
  dist[0] = 0;
  const queue = new Int32Array(nA * nB);
  let head = 0, tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0, b = cur % nB;
    const d = dist[cur] + 1;
    for (let k = 0; k < 10; k++) {
      const ni = moveA[a * 10 + k] * nB + moveB[b * 10 + k];
      if (dist[ni] === 255) { dist[ni] = d; queue[tail++] = ni; }
    }
  }
  return dist;
}

// ---------------------------------------------------------------- search
let nodes = 0;
let nodeBudget = Number.MAX_SAFE_INTEGER;
let attemptLimit = Number.MAX_SAFE_INTEGER;
let attemptAborted = false;
const solStack: number[] = [];
let phase1Len = 0;
// Failed phase-2 (state, depth) pairs for the cube being solved: a state that
// cannot be solved within `depth` moves never needs re-checking at that depth.
const phase2FailCache = new Set<number>();

function phase2(corn: number, edge: number, sp: number, depth: number, prevFace: number): boolean {
  if (corn === 0 && edge === 0 && sp === 0) return true;
  if (depth === 0) return false;
  if (++nodes > nodeBudget || nodes > attemptLimit) { attemptAborted = true; return false; }
  const h = Math.max(pruneCS[corn * 24 + sp], pruneES[edge * 24 + sp]);
  if (h > depth) return false;
  const cacheKey = (((corn * 40320 + edge) * 24 + sp) * 32 + depth) * 8 + (prevFace + 1);
  if (phase2FailCache.has(cacheKey)) return false;
  const abortedBefore = attemptAborted;
  for (let k = 0; k < 10; k++) {
    const m = P2MOVES[k];
    const face = (m / 3) | 0;
    if (face === prevFace || (face % 3 === prevFace % 3 && face < prevFace)) continue;
    solStack.push(m);
    if (phase2(cornMove[corn * 10 + k], edgeMove[edge * 10 + k], slicePermMove[sp * 10 + k], depth - 1, face)) return true;
    solStack.pop();
    if (attemptAborted) return false;
  }
  if (!abortedBefore && phase2FailCache.size < 4_000_000) phase2FailCache.add(cacheKey);
  return false;
}

function mergeMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const face = (m / 3) | 0, pow = (m % 3) + 1; // quarter turns clockwise: 1,2,3
    const last = out[out.length - 1];
    if (last !== undefined && ((last / 3) | 0) === face) {
      const np = (((last % 3) + 1) + pow) % 4;
      out.pop();
      if (np !== 0) out.push(face * 3 + (np - 1));
    } else out.push(m);
  }
  return out;
}

const PHASE2_ATTEMPT_CAP = 250_000;
const ENDPOINT_CAP = 40_000;

// Enumerate phase-1 endpoints at one exact depth, in a fixed order, and try
// to complete each with a phase-2 search that would improve on `best`.
const enumStack: number[] = [];
let enumBest: number[] = [];
let enumEndpoints = 0;

function enumPhase1(cube: any, twist: number, flip: number, slice: number, depth: number, prevFace: number): void {
  if (nodes > nodeBudget || enumEndpoints >= ENDPOINT_CAP) return;
  if (depth === 0) {
    if (twist !== 0 || flip !== 0 || slice !== 0) return;
    enumEndpoints++;
    const d1 = enumStack.length;
    if (d1 >= enumBest.length) return;
    let c = cube;
    for (let i = 0; i < d1; i++) c = multiply(c, MOVES[enumStack[i]]);
    const corn = permCoord(c.cp, 8);
    const edge = permCoord(c.ep.slice(0, 8), 8);
    const sp = slicePermCoord(c.ep);
    const h2 = Math.max(pruneCS[corn * 24 + sp], pruneES[edge * 24 + sp]);
    if (d1 + h2 >= enumBest.length) return;
    const prev2 = d1 > 0 ? ((enumStack[d1 - 1] / 3) | 0) : -1;
    for (let d2 = h2; d2 < enumBest.length - d1; d2++) {
      solStack.length = 0;
      for (let i = 0; i < d1; i++) solStack.push(enumStack[i]);
      attemptAborted = false;
      attemptLimit = nodes + PHASE2_ATTEMPT_CAP;
      const ok = phase2(corn, edge, sp, d2, prev2);
      attemptLimit = Number.MAX_SAFE_INTEGER;
      if (ok) {
        const merged = mergeMoves(solStack.slice(0, d1 + d2));
        if (merged.length < enumBest.length) enumBest = merged;
        return;
      }
      if (attemptAborted || nodes > nodeBudget) return;
    }
    return;
  }
  if (++nodes > nodeBudget) return;
  const h = Math.max(pruneTS[twist * NSLICE + slice], pruneFS[flip * NSLICE + slice]);
  if (h > depth) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace || (face % 3 === prevFace % 3 && face < prevFace)) continue;
    enumStack.push(m);
    enumPhase1(cube, twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth - 1, face);
    enumStack.pop();
    if (nodes > nodeBudget || enumEndpoints >= ENDPOINT_CAP) return;
  }
}

function solveCube(cube: any, budget: number): number[] {
  phase2FailCache.clear();
  let best = greedy(cube);
  if (best.length <= 1) return best;
  const twist = twistCoord(cube.co), flip = flipCoord(cube.eo), slice = sliceCoord(cube.ep);
  const lb = Math.max(pruneTS[twist * NSLICE + slice], pruneFS[flip * NSLICE + slice]);
  nodes = 0;
  nodeBudget = budget;
  enumBest = best;
  for (let d1 = lb; d1 <= lb + 6 && d1 < enumBest.length; d1++) {
    enumStack.length = 0;
    enumEndpoints = 0;
    enumPhase1(cube, twist, flip, slice, d1, -1);
    if (nodes > nodeBudget) break;
  }
  return enumBest;
}

// Phase-1-only search: succeeds as soon as the subgroup is reached.
function phase1Only(twist: number, flip: number, slice: number, depth: number, prevFace: number): boolean {
  if (twist === 0 && flip === 0 && slice === 0) return true;
  if (depth === 0) return false;
  if (++nodes > nodeBudget) return false;
  const h = Math.max(pruneTS[twist * NSLICE + slice], pruneFS[flip * NSLICE + slice]);
  if (h > depth) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace || (face % 3 === prevFace % 3 && face < prevFace)) continue;
    solStack[phase1Len++] = m;
    if (phase1Only(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depth - 1, face)) return true;
    phase1Len--;
  }
  return false;
}

// Fallback: plain IDA* on each phase separately (always terminates quickly).
function greedy(cube: any): number[] {
  nodes = 0;
  nodeBudget = 60_000_000; // hard bound: a fallback must never hang the run
  const twist = twistCoord(cube.co), flip = flipCoord(cube.eo), slice = sliceCoord(cube.ep);
  const lb = Math.max(pruneTS[twist * NSLICE + slice], pruneFS[flip * NSLICE + slice]);
  for (let d1 = lb; d1 <= 14; d1++) {
    solStack.length = 0;
    phase1Len = 0;
    if (phase1Only(twist, flip, slice, d1, -1)) {
      const p1 = solStack.slice(0, phase1Len);
      let c = cube;
      for (const m of p1) c = multiply(c, MOVES[m]);
      const corn = permCoord(c.cp, 8), edge = permCoord(c.ep.slice(0, 8), 8), sp = slicePermCoord(c.ep);
      const lb2 = Math.max(pruneCS[corn * 24 + sp], pruneES[edge * 24 + sp]);
      for (let d2 = lb2; d2 <= 20; d2++) {
        solStack.length = phase1Len;
        if (phase2(corn, edge, sp, d2, phase1Len > 0 ? ((p1[phase1Len - 1] / 3) | 0) : -1)) {
          return mergeMoves(solStack.slice());
        }
        solStack.length = phase1Len;
      }
    }
  }
  return [];
}

// ---------------------------------------------------------------- orientations
// The two-phase decomposition depends on which axis is the phase-2 axis.
// Solving the cube in three rotated frames (phase-2 axis = U/D, F/B, R/L)
// and keeping the shortest solution is worth a move or two on most cubes.
// A rotation is built geometrically: every facelet has a 3D position and an
// outward normal; rotating both gives the facelet permutation, and the face
// permutation used to map solution moves back to the original frame.
type V3 = [number, number, number];
const FACE_NORMALS: V3[] = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U R F D L B
const FACE_UP: V3[] = [[0, 0, -1], [0, 1, 0], [0, 1, 0], [0, 0, 1], [0, 1, 0], [0, 1, 0]];
const FACE_RIGHT: V3[] = [[1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];
function faceletPosNormal(idx: number): { pos: V3; nor: V3 } {
  const face = (idx / 9) | 0, k = idx % 9, row = (k / 3) | 0, col = k % 3;
  const n = FACE_NORMALS[face], u = FACE_UP[face], r = FACE_RIGHT[face];
  const pos: V3 = [
    n[0] + r[0] * (col - 1) + u[0] * (1 - row),
    n[1] + r[1] * (col - 1) + u[1] * (1 - row),
    n[2] + r[2] * (col - 1) + u[2] * (1 - row),
  ];
  return { pos, nor: n };
}
function buildRotation(rot: (v: V3) => V3): { perm: number[]; faceMap: number[] } {
  const key = (p: V3, n: V3) => p.join(',') + '|' + n.join(',');
  const target = new Map<string, number>();
  for (let i = 0; i < 54; i++) { const { pos, nor } = faceletPosNormal(i); target.set(key(pos, nor), i); }
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const { pos, nor } = faceletPosNormal(i);
    perm[i] = target.get(key(rot(pos), rot(nor)))!;
  }
  // faceMap[rotated face] = original face: the rotated frame's face f' holds
  // the facelets whose original normal n satisfies rot(n) = normal(f').
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const rn = rot(FACE_NORMALS[f]);
    for (let g = 0; g < 6; g++) if (FACE_NORMALS[g][0] === rn[0] && FACE_NORMALS[g][1] === rn[1] && FACE_NORMALS[g][2] === rn[2]) faceMap[g] = f;
  }
  return { perm, faceMap };
}
type Rotation = { perm: number[]; faceMap: number[]; lambda: number[] };
function withRelabel(r: { perm: number[]; faceMap: number[] }): Rotation {
  // After rotating positions, the centres have moved too; relabel colours so
  // each centre is home again (lambda[original face] = frame face it went to).
  const lambda = new Array(6);
  for (let g = 0; g < 6; g++) lambda[r.faceMap[g]] = g;
  return { ...r, lambda };
}
const ROTATIONS: (Rotation | null)[] = [
  null, // identity: phase-2 axis U/D
  withRelabel(buildRotation(([x, y, z]) => [x, z, -y])), // U/D axis becomes F/B
  withRelabel(buildRotation(([x, y, z]) => [-y, x, z])), // U/D axis becomes R/L
];
function rotateString(s: string, rot: Rotation): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = s[i];
  const F = 'URFDLB';
  return out.map((ch) => F[rot.lambda[F.indexOf(ch)]]).join('');
}
function unmapMoves(moves: number[], faceMap: number[]): number[] {
  return moves.map((m) => faceMap[(m / 3) | 0] * 3 + (m % 3));
}

// ---------------------------------------------------------------- main
const FACE_NAMES = 'URFDLB';
function moveName(m: number) { return FACE_NAMES[(m / 3) | 0] + ['', '2', "'"][m % 3]; }

buildTables();
buildPruning();
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const PER_ORIENTATION_BUDGET = 9_000_000;
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  let best: number[] | null = null;
  for (const rot of ROTATIONS) {
    if (best !== null && best.length <= 16) break;
    const s = rot === null ? facelets : rotateString(facelets, rot);
    const cube = fromFacelets(s);
    let moves = solveCube(cube, PER_ORIENTATION_BUDGET);
    if (rot !== null) moves = unmapMoves(moves, rot.faceMap);
    if (best === null || moves.length < best.length) best = moves;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (best ?? []).map(moveName).join(' ') + '\n');
}
