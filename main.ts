// Rubik's Cube solver v2 — fresh two-phase solver, written from scratch.
// Kociemba two-phase with exact phase-1 pruning tables (twist x flip, twist x
// slice, flip x slice), optimal phase-2 pruning tables (corner x slice,
// edge x slice), inverse-cube search, 3-axis search and premove tails.
// Deterministic: every budget is counted in search nodes, never wall time.
// Node 22, no dependencies, no network, no clock.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cubie model
// Faces U R F D L B; corners URF UFL ULB UBR DFR DLF DBL DRB (0..7);
// edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A move is face*3+power:
// power 0 quarter turn, 1 half turn, 2 counter-quarter. Multiplication
// convention: (A*B).cp[to] = A.cp[B.cp[to]], co adds B.co[to].
const FACES = 'URFDLB';
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], [4, 1, 2, 0, 7, 5, 6, 3], [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4], [0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 3, 7, 4, 5, 2, 6],
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], [2, 0, 0, 1, 1, 0, 0, 2], [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 0, 2, 1, 0], [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];
const AXIS_OF = [0, 1, 2, 0, 1, 2]; // face -> axis (U/D 0, R/L 1, F/B 2)
const MOVE_NAME = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Phase-2 moves only (the H subgroup): U U2 U' D D2 D' R2 L2 F2 B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

// A cubie state: plain arrays (lengths 8, 8, 12, 12).
type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };
const solvedCubie = (): Cubie => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// Apply one face turn (face 0..5) to a cubie state, in place.
function turnFace(c: Cubie, face: number): void {
  const cp = BASIC_CP[face], co = BASIC_CO[face], ep = BASIC_EP[face], eo = BASIC_EO[face];
  const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = cp[to]; ncp[to] = c.cp[f]; nco[to] = (c.co[f] + co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = ep[to]; nep[to] = c.ep[f]; neo[to] = (c.eo[f] + eo[to]) % 2; }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}
// Apply one move number (face*3+power) to a cubie state, in place.
function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0, times = (m % 3) + 1;
  for (let k = 0; k < times; k++) turnFace(c, face);
}
function applyMoves(c: Cubie, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}
function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function invertCubie(c: Cubie): Cubie {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
function invertMoves(moves: number[]): number[] {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = (m % 3 === 1) ? m : ((m / 3) | 0) * 3 + (2 - (m % 3));
  }
  return out;
}

// ------------------------------------------------------- facelet <-> cubie
const fidx = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)],
  [fidx('U', 2), fidx('B', 2)], [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)], [fidx('F', 6), fidx('R', 4)],
  [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ------------------------------------------------------------ coordinates
// twist: co[0..6] base 3. flip: eo[0..10] base 2. slice: positions of the four
// E-slice edges (values 8..11) among the 12 edge positions, colex index.
// cp: corner permutation Lehmer code. ep8: permutation of the eight U/D edges
// (values 0..7) over positions 0..7, Lehmer code. sp: permutation of the four
// slice edges over positions 8..11, Lehmer code.
function twistOf(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function flipOf(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function sliceOf(c: Cubie): number {
  const p: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) p.push(i);
  // Relabeled so the solved cube is 0 (raw colex of the solved arrangement
  // is 494); the pruning BFS starts at 0, so the goal must be 0.
  return 494 - (BINOM[p[0]][1] + BINOM[p[1]][2] + BINOM[p[2]][3] + BINOM[p[3]][4]);
}
function lehmer(arr: number[]): number {
  let idx = 0;
  const n = arr.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (arr[j] < arr[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function cpOf(c: Cubie): number { return lehmer(c.cp); }
function ep8Of(c: Cubie): number { return lehmer(c.ep.slice(0, 8)); }
function spOf(c: Cubie): number {
  return lehmer([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}
function unlehmer(idx: number, n: number): number[] {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out: number[] = [];
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (rest / f) | 0;
    rest %= f;
    out.push(avail.splice(d, 1)[0]);
  }
  return out;
}
function untwist(t: number): number[] {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function unflip(f: number): number[] {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; sum += eo[i]; f = (f / 2) | 0; }
  eo[11] = sum % 2;
  return eo;
}
function unslice(idx: number): number[] {
  // positions p0<p1<p2<p3 with idx = 494 - (C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4))
  const p = [0, 0, 0, 0];
  let rest = 494 - idx;
  for (let k = 4; k >= 1; k--) {
    let pos = k - 1;
    while (BINOM[pos + 1][k] <= rest) pos++;
    p[k - 1] = pos;
    rest -= BINOM[pos][k];
  }
  const isSlice = new Array(12).fill(false);
  for (const q of p) isSlice[q] = true;
  // edges: slice edges 8..11 at p0..p3, other edges 0..7 elsewhere, in order
  const ep = new Array(12);
  let si = 0, oi = 0;
  for (let i = 0; i < 12; i++) ep[i] = isSlice[i] ? 8 + si++ : oi++;
  return ep;
}

// ------------------------------------------------------------- move tables
// All built at runtime from the cubie model above (nothing shipped).
let TWIST_MOVE: Int32Array; // [2187][18]
let FLIP_MOVE: Int32Array;  // [2048][18]
let SLICE_MOVE: Int32Array; // [495][18]
let CP_MOVE: Int32Array;    // [40320][10] phase-2 moves
let EP_MOVE: Int32Array;    // [40320][10]
let SP_MOVE: Int32Array;    // [24][10]

function buildMoveTables(): void {
  TWIST_MOVE = new Int32Array(2187 * 18);
  FLIP_MOVE = new Int32Array(2048 * 18);
  SLICE_MOVE = new Int32Array(495 * 18);
  CP_MOVE = new Int32Array(40320 * 10);
  EP_MOVE = new Int32Array(40320 * 10);
  SP_MOVE = new Int32Array(24 * 10);
  // twist: cube with identity permutation, orientation t
  for (let t = 0; t < 2187; t++) {
    const co = untwist(t);
    for (let m = 0; m < 18; m++) {
      const c = solvedCubie();
      c.co = co.slice();
      applyMove(c, m);
      TWIST_MOVE[t * 18 + m] = twistOf(c);
    }
  }
  // flip: cube with identity permutation, orientation f
  for (let f = 0; f < 2048; f++) {
    const eo = unflip(f);
    for (let m = 0; m < 18; m++) {
      const c = solvedCubie();
      c.eo = eo.slice();
      applyMove(c, m);
      FLIP_MOVE[f * 18 + m] = flipOf(c);
    }
  }
  // slice: cube with slice edges at the decoded positions
  for (let s = 0; s < 495; s++) {
    const ep = unslice(s);
    for (let m = 0; m < 18; m++) {
      const c = solvedCubie();
      c.ep = ep.slice();
      applyMove(c, m);
      SLICE_MOVE[s * 18 + m] = sliceOf(c);
    }
  }
  // phase-2 permutation tables, over the 10 H moves
  for (let i = 0; i < 40320; i++) {
    const cp = unlehmer(i, 8);
    const ep8 = unlehmer(i, 8);
    for (let j = 0; j < 10; j++) {
      const m = P2_MOVES[j];
      const c1 = solvedCubie();
      c1.cp = cp.slice();
      applyMove(c1, m);
      CP_MOVE[i * 10 + j] = cpOf(c1);
      const c2 = solvedCubie();
      c2.ep = ep8.concat([8, 9, 10, 11]);
      applyMove(c2, m);
      EP_MOVE[i * 10 + j] = ep8Of(c2);
    }
  }
  for (let i = 0; i < 24; i++) {
    const sp = unlehmer(i, 4);
    for (let j = 0; j < 10; j++) {
      const m = P2_MOVES[j];
      const c = solvedCubie();
      c.ep = [0, 1, 2, 3, 4, 5, 6, 7, sp[0] + 8, sp[1] + 8, sp[2] + 8, sp[3] + 8];
      applyMove(c, m);
      SP_MOVE[i * 10 + j] = spOf(c);
    }
  }
}

// ---------------------------------------------------------- pruning tables
// BFS distances, built at runtime. Phase 1: twist x flip (2187x2048),
// twist x slice (2187x495), flip x slice (2048x495). Phase 2: corner-perm x
// slice-perm (40320x24), edge-perm x slice-perm (40320x24).
let TF_PRUN: Int8Array;
let TS_PRUN: Int8Array;
let FS_PRUN: Int8Array;
let CPSP_PRUN: Int8Array;
let EPSP_PRUN: Int8Array;

function bfsFill(tab: Int8Array, sizeA: number, sizeB: number, moveA: Int32Array, moveB: Int32Array, nMoves: number, queue: Int32Array): void {
  tab.fill(-1);
  tab[0] = 0;
  queue[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0, b = cur % sizeB;
    const d = tab[cur] + 1;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ni = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (tab[ni] < 0) { tab[ni] = d; queue[tail++] = ni; }
    }
  }
}

function buildPruningTables(): void {
  TF_PRUN = new Int8Array(2187 * 2048);
  TS_PRUN = new Int8Array(2187 * 495);
  FS_PRUN = new Int8Array(2048 * 495);
  CPSP_PRUN = new Int8Array(40320 * 24);
  EPSP_PRUN = new Int8Array(40320 * 24);
  // One queue buffer reused, sized for the largest table (twist x flip).
  const queue = new Int32Array(2187 * 2048);
  bfsFill(TF_PRUN, 2187, 2048, TWIST_MOVE, FLIP_MOVE, 18, queue);
  bfsFill(TS_PRUN, 2187, 495, TWIST_MOVE, SLICE_MOVE, 18, queue);
  bfsFill(FS_PRUN, 2048, 495, FLIP_MOVE, SLICE_MOVE, 18, queue);
  bfsFill(CPSP_PRUN, 40320, 24, CP_MOVE, SP_MOVE, 10, queue);
  bfsFill(EPSP_PRUN, 40320, 24, EP_MOVE, SP_MOVE, 10, queue);
}

function h1(tw: number, fl: number, sl: number): number {
  const a = TF_PRUN[tw * 2048 + fl];
  const b = TS_PRUN[tw * 495 + sl];
  const c = FS_PRUN[fl * 495 + sl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function h2(cp: number, ep: number, sp: number): number {
  const a = CPSP_PRUN[cp * 24 + sp];
  const b = EPSP_PRUN[ep * 24 + sp];
  return a > b ? a : b;
}

// ------------------------------------------------------------------ search
// Node budget (deterministic): every decision below comes from node counts
// and found lengths, never from the wall clock.
const PER_CUBE_NODES = 5000000;
const INIT_CAP = 500000;

let nodes = 0;          // nodes spent in the current variant
let nodeCap = 0;        // absolute node cap for the current variant
let aborted = false;    // set when the cap is hit, unwinds the search
let path1 = new Int8Array(32);
let path2 = new Int8Array(32);
let foundLen2 = 0;
let foundSol: number[] | null = null;

// Scratch arrays for replaying a phase-1 path onto a cube.
const S_CP = new Array(8), S_CO = new Array(8), S_EP = new Array(12), S_EO = new Array(12);
function applyMoveArr(cp: number[], co: number[], ep: number[], eo: number[], m: number): void {
  const face = (m / 3) | 0, times = (m % 3) + 1;
  const cpB = BASIC_CP[face], coB = BASIC_CO[face], epB = BASIC_EP[face], eoB = BASIC_EO[face];
  for (let k = 0; k < times; k++) {
    for (let to = 0; to < 8; to++) { const f = cpB[to]; S_CP[to] = cp[f]; S_CO[to] = (co[f] + coB[to]) % 3; }
    for (let to = 0; to < 12; to++) { const f = epB[to]; S_EP[to] = ep[f]; S_EO[to] = (eo[f] + eoB[to]) % 2; }
    for (let i = 0; i < 8; i++) { cp[i] = S_CP[i]; co[i] = S_CO[i]; }
    for (let i = 0; i < 12; i++) { ep[i] = S_EP[i]; eo[i] = S_EO[i]; }
  }
}

// Candidate buffers, one row per search depth (recursion must not clobber
// its parent's candidate list).
const CAND2_J = new Int8Array(32 * 10);
const CAND2_H = new Int8Array(32 * 10);
const CAND2_CP = new Int32Array(32 * 10);
const CAND2_EP = new Int32Array(32 * 10);
const CAND2_SP = new Int32Array(32 * 10);

// Phase-2 DFS over the 10 H moves. Returns true when a completion is found.
function dfs2(cp: number, ep: number, sp: number, h: number, depth: number, limit: number, lastFace: number, prevFace: number): boolean {
  if (++nodes > nodeCap) { aborted = true; return false; }
  if (cp === 0 && ep === 0 && sp === 0) { foundLen2 = depth; return true; }
  if (depth + h > limit) return false;
  const base = depth * 10;
  // Collect the allowed moves, ordered by the child's heuristic (greedy first).
  let n = 0;
  for (let j = 0; j < 10; j++) {
    const m = P2_MOVES[j];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (prevFace >= 0 && AXIS_OF[f] === AXIS_OF[lastFace] && AXIS_OF[lastFace] === AXIS_OF[prevFace]) continue;
    const ncp = CP_MOVE[cp * 10 + j];
    const nep = EP_MOVE[ep * 10 + j];
    const nsp = SP_MOVE[sp * 10 + j];
    const nh = h2(ncp, nep, nsp);
    if (depth + 1 + nh > limit) continue;
    CAND2_J[base + n] = j; CAND2_H[base + n] = nh;
    CAND2_CP[base + n] = ncp; CAND2_EP[base + n] = nep; CAND2_SP[base + n] = nsp;
    n++;
  }
  // Insertion sort by heuristic, ascending.
  for (let a = 1; a < n; a++) {
    const hj = CAND2_H[base + a], jj = CAND2_J[base + a];
    const cj = CAND2_CP[base + a], ej = CAND2_EP[base + a], sj = CAND2_SP[base + a];
    let b = a - 1;
    while (b >= 0 && CAND2_H[base + b] > hj) {
      CAND2_H[base + b + 1] = CAND2_H[base + b]; CAND2_J[base + b + 1] = CAND2_J[base + b];
      CAND2_CP[base + b + 1] = CAND2_CP[base + b]; CAND2_EP[base + b + 1] = CAND2_EP[base + b];
      CAND2_SP[base + b + 1] = CAND2_SP[base + b];
      b--;
    }
    CAND2_H[base + b + 1] = hj; CAND2_J[base + b + 1] = jj;
    CAND2_CP[base + b + 1] = cj; CAND2_EP[base + b + 1] = ej; CAND2_SP[base + b + 1] = sj;
  }
  for (let k = 0; k < n; k++) {
    const m = P2_MOVES[CAND2_J[base + k]];
    path2[depth] = m;
    if (dfs2(CAND2_CP[base + k], CAND2_EP[base + k], CAND2_SP[base + k], CAND2_H[base + k], depth + 1, limit, (m / 3) | 0, lastFace)) return true;
    if (aborted) return false;
  }
  return false;
}

// The root cube of the current variant (phase-1 search replays the path onto it).
let rootCp: number[] = [];
let rootCo: number[] = [];
let rootEp: number[] = [];
let rootEo: number[] = [];

// Try a phase-2 completion from an H node reached at phase-1 depth d1.
function tryPhase2(d1: number, maxDepth: number): boolean {
  const cp = rootCp.slice(), co = rootCo.slice(), ep = rootEp.slice(), eo = rootEo.slice();
  for (let i = 0; i < d1; i++) applyMoveArr(cp, co, ep, eo, path1[i]);
  const c0 = cpOf({ cp, co, ep, eo } as Cubie);
  const e0 = ep8Of({ cp, co, ep, eo } as Cubie);
  const s0 = spOf({ cp, co, ep, eo } as Cubie);
  const h = h2(c0, e0, s0);
  if (d1 + h > maxDepth) return false;
  foundLen2 = -1;
  if (!dfs2(c0, e0, s0, h, 0, maxDepth - d1, -1, -1)) return false;
  foundSol = [];
  for (let i = 0; i < d1; i++) foundSol.push(path1[i]);
  for (let i = 0; i < foundLen2; i++) foundSol.push(path2[i]);
  return true;
}

// Candidate buffers for phase 1, one row per search depth.
const CAND1_M = new Int8Array(32 * 18);
const CAND1_H = new Int8Array(32 * 18);
const CAND1_TW = new Int32Array(32 * 18);
const CAND1_FL = new Int32Array(32 * 18);
const CAND1_SL = new Int32Array(32 * 18);

// Phase-1 IDA* with a tight depth limit d1Limit. Phase 2 is only tried at
// H nodes reached at exactly depth d1Limit: shorter phase-1 solutions were
// already tried at smaller d1 levels, so this avoids re-trying them.
function dfs1(tw: number, fl: number, sl: number, h: number, depth: number, d1Limit: number, totalLimit: number, lastFace: number, prevFace: number): boolean {
  if (++nodes > nodeCap) { aborted = true; return false; }
  if (tw === 0 && fl === 0 && sl === 0 && depth === d1Limit) {
    if (tryPhase2(depth, totalLimit)) return true;
    if (aborted) return false;
  }
  if (depth + h > d1Limit) return false;
  const base = depth * 18;
  let n = 0;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (prevFace >= 0 && AXIS_OF[f] === AXIS_OF[lastFace] && AXIS_OF[lastFace] === AXIS_OF[prevFace]) continue;
    const ntw = TWIST_MOVE[tw * 18 + m];
    const nfl = FLIP_MOVE[fl * 18 + m];
    const nsl = SLICE_MOVE[sl * 18 + m];
    const nh = h1(ntw, nfl, nsl);
    if (depth + 1 + nh > d1Limit) continue;
    CAND1_M[base + n] = m; CAND1_H[base + n] = nh;
    CAND1_TW[base + n] = ntw; CAND1_FL[base + n] = nfl; CAND1_SL[base + n] = nsl;
    n++;
  }
  // Insertion sort by heuristic, ascending (greedy first).
  for (let a = 1; a < n; a++) {
    const hj = CAND1_H[base + a], mj = CAND1_M[base + a];
    const tj = CAND1_TW[base + a], fj = CAND1_FL[base + a], sj = CAND1_SL[base + a];
    let b = a - 1;
    while (b >= 0 && CAND1_H[base + b] > hj) {
      CAND1_H[base + b + 1] = CAND1_H[base + b]; CAND1_M[base + b + 1] = CAND1_M[base + b];
      CAND1_TW[base + b + 1] = CAND1_TW[base + b]; CAND1_FL[base + b + 1] = CAND1_FL[base + b];
      CAND1_SL[base + b + 1] = CAND1_SL[base + b];
      b--;
    }
    CAND1_H[base + b + 1] = hj; CAND1_M[base + b + 1] = mj;
    CAND1_TW[base + b + 1] = tj; CAND1_FL[base + b + 1] = fj; CAND1_SL[base + b + 1] = sj;
  }
  for (let k = 0; k < n; k++) {
    const m = CAND1_M[base + k];
    path1[depth] = m;
    if (dfs1(CAND1_TW[base + k], CAND1_FL[base + k], CAND1_SL[base + k], CAND1_H[base + k], depth + 1, d1Limit, totalLimit, (m / 3) | 0, lastFace)) return true;
    if (aborted) return false;
  }
  return false;
}

// One bounded search: find any solution of the root cube of length
// <= totalLimit. Phase-1 depth is iterated from its lower bound upward
// (tight IDA* levels), phase 2 is tried at each level's H nodes.
function searchTotal(root: Cubie, totalLimit: number, cap: number): number[] | null {
  rootCp = root.cp.slice(); rootCo = root.co.slice();
  rootEp = root.ep.slice(); rootEo = root.eo.slice();
  nodeCap = cap;
  aborted = false;
  foundSol = null;
  const tw = twistOf(root), fl = flipOf(root), sl = sliceOf(root);
  const h = h1(tw, fl, sl);
  if (h > totalLimit) return null;
  for (let d1 = h; d1 <= 12 && d1 <= totalLimit; d1++) {
    dfs1(tw, fl, sl, h, 0, d1, totalLimit, -1, -1);
    if (foundSol) return foundSol;
    if (aborted) return null;
  }
  return foundSol;
}

// Solve one cube variant (fixed root cube) within a node budget.
// First finds any solution (total <= 22), then keeps beating the incumbent.
function solveVariant(root: Cubie, budget: number): { sol: number[] | null; spent: number } {
  nodes = 0;
  let best: number[] | null = null;
  const lower = h1(twistOf(root), flipOf(root), sliceOf(root));
  // Initializer: any solution at total <= 22, cheap cap.
  let sol = searchTotal(root, 22, Math.min(budget, INIT_CAP));
  if (!sol) sol = searchTotal(root, 24, budget);
  if (sol) best = sol;
  // Improvement rounds: look for strictly shorter solutions.
  while (best && nodes < budget) {
    const target = best.length - 1;
    if (target < lower) break;
    const s = searchTotal(root, target, budget);
    if (s) best = s;
    else break;
  }
  return { sol: best, spent: nodes };
}

// ------------------------------------------------------- axes and premoves
// A whole-cube rotation as a cubie state. rho[oldFace] = newFace: the face
// that was `oldFace` moves to the position of `newFace`. The rotation is
// built from the face geometry (a rotation moves centres, so it cannot be
// read back through fromFacelets, which only accepts face-turn states).
function rotationCubie(rho: number[]): Cubie {
  const cornerFaces: number[][] = CORNER_FACELET.map((fl) => fl.map((x) => (x / 9) | 0));
  const edgeFaces: number[][] = EDGE_FACELET.map((fl) => fl.map((x) => (x / 9) | 0));
  const keyOf = (fs: number[]): string => fs.slice().sort((a, b) => a - b).join(',');
  const cornerKey = cornerFaces.map(keyOf);
  const edgeKey = edgeFaces.map(keyOf);
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let p = 0; p < 8; p++) {
    const nf = cornerFaces[p].map((f) => rho[f]);
    const p2 = cornerKey.indexOf(keyOf(nf));
    cp[p2] = p;
    const fud = cornerFaces[p].find((f) => f === 0 || f === 3) as number;
    co[p2] = cornerFaces[p2].indexOf(rho[fud]);
  }
  for (let p = 0; p < 12; p++) {
    const nf = edgeFaces[p].map((f) => rho[f]);
    const p2 = edgeKey.indexOf(keyOf(nf));
    ep[p2] = p;
    eo[p2] = edgeFaces[p2].indexOf(rho[edgeFaces[p][0]]);
  }
  return { cp, co, ep, eo };
}

// Cubie multiplication A*B (apply B, then A), for arbitrary cubes.
function multiplyCubie(A: Cubie, B: Cubie): Cubie {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const f = B.cp[to]; cp[to] = A.cp[f]; co[to] = (A.co[f] + B.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const f = B.ep[to]; ep[to] = A.ep[f]; eo[to] = (A.eo[f] + B.eo[to]) % 2; }
  return { cp, co, ep, eo };
}

// Relabel a facelet string by a face permutation sigma (old face -> new face).
function relabelFacelets(s: string, sigma: string[]): string {
  let out = '';
  for (let i = 0; i < s.length; i++) out += sigma[FACES.indexOf(s[i])];
  return out;
}
function toFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}
// The three UD axes: identity, R-as-U, F-as-U. Each entry: sigma maps an old
// face letter to the new frame's letter; inv maps a new-frame face back.
const AXES: { sigma: string[]; inv: string[] }[] = (() => {
  const mk = (map: Record<string, string>) => {
    const sigma = FACES.split('').map((f) => map[f]);
    const inv = new Array(6);
    for (let i = 0; i < 6; i++) inv[FACES.indexOf(sigma[i])] = FACES[i];
    return { sigma, inv };
  };
  return [
    mk({ U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' }),
    mk({ U: 'L', R: 'U', F: 'F', D: 'R', L: 'D', B: 'B' }), // R becomes U
    mk({ U: 'B', R: 'R', F: 'U', D: 'F', L: 'L', B: 'D' }), // F becomes U
  ];
})();

function mapMovesBack(moves: number[], inv: string[]): number[] {
  return moves.map((m) => {
    const face = (m / 3) | 0;
    return FACES.indexOf(inv[face]) * 3 + (m % 3);
  });
}

// Solve one cube: base axis normal + inverse, other axes, then premove tails.
// Stops early once the incumbent is 17 or shorter. Node budget is per cube.
function solveCube(root: Cubie, cubeBudget: number): number[] {
  let best: number[] | null = null;
  let spent = 0;
  const consider = (sol: number[] | null): void => {
    if (sol && (!best || sol.length < best.length)) best = sol;
  };
  const variants: { cube: Cubie; mapBack: ((s: number[]) => number[]) | null; isInverse: boolean }[] = [];
  for (let a = 0; a < 3; a++) {
    // The axis variant is the cube conjugated by the rotation: C' = R*C*R^-1.
    // A solution S' of C' maps back with the face map `sigma` (verified by
    // exhaustive self-test: F1 conjugation + map sigma solves the cube).
    const rho = AXES[a].sigma.map((f) => FACES.indexOf(f));
    const rot = rotationCubie(rho);
    const rel = multiplyCubie(multiplyCubie(rot, root), invertCubie(rot));
    const sigma = AXES[a].sigma;
    const mapBack = a === 0 ? null : (s: number[]): number[] => mapMovesBack(s, sigma);
    variants.push({ cube: rel, mapBack, isInverse: false });
    variants.push({ cube: invertCubie(rel), mapBack, isInverse: true });
  }
  // variants order: axis0 normal, axis0 inverse, axis1 normal, axis1 inverse, ...
  // An inverse variant's solution is inverted first (solves the rotated cube),
  // then its faces are mapped back to the original frame.
  let vi = 0;
  for (const v of variants) {
    if (best && best.length <= 17) break;
    const remaining = cubeBudget - spent;
    if (remaining <= 0) break;
    const nLeft = variants.length - vi;
    const cap = Math.max(200000, Math.floor(remaining / nLeft));
    const r = solveVariant(v.cube, cap);
    spent += r.spent;
    if (r.sol) {
      let s = r.sol;
      if (v.isInverse) s = invertMoves(s);
      if (v.mapBack) s = v.mapBack(s);
      consider(s);
    }
    vi++;
  }
  // Premove tails: for each single move Q, look for a solution of root*Q with
  // total length strictly below the incumbent.
  if (best && best.length > 17 && spent < cubeBudget) {
    for (let q = 0; q < 18 && spent < cubeBudget; q++) {
      const target = best.length - 1 - 1; // one premove move + the rest
      if (target < 12) break;
      const c1 = { cp: root.cp.slice(), co: root.co.slice(), ep: root.ep.slice(), eo: root.eo.slice() };
      applyMove(c1, q);
      const remaining = cubeBudget - spent;
      const left = 18 - q;
      const cap = Math.max(50000, Math.floor(remaining / left));
      nodes = 0;
      const s = searchTotal(c1, target, cap);
      spent += nodes;
      if (s) consider([q].concat(s));
    }
  }
  // Fallback: if nothing was found (should not happen), return an empty move
  // list rather than an invalid one; the entry stays answerable but scores 0.
  return best ?? [];
}

// --------------------------------------------------------------------- main
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();
for (const id of readdirSync(I).sort()) {
  const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(s);
  let moves: number[] = [];
  if (cube) {
    moves = solveCube(cube, PER_CUBE_NODES);
    // Self-check: never write a solution that does not solve the cube.
    const check: Cubie = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    applyMoves(check, moves);
    if (!isSolved(check)) moves = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
}
