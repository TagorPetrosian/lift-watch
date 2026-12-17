// Pure analysis: per-frame pose landmarks -> smoothed signals -> reps, phases, metrics, checks.
// No DOM access here so it can be unit tested in Node.
import type { PoseTrack } from './pose';
import type { Basis, SourceId } from './sources';

export type Pt = { x: number; y: number };
export type Status = 'pass' | 'warn' | 'fail';
/** Presses are still analysed on their own; the Olympic lifts are analysed from a composition. */
export type PressId = 'push-press' | 'strict-press';

export interface PressDef {
  title: string;
  /** Phase names in order. Each rep marks the frame where each phase starts. */
  phases: string[];
}

export const PRESSES: Record<PressId, PressDef> = {
  'push-press': { title: 'Push press', phases: ['dip', 'press', 'lockout', 'lower'] },
  'strict-press': { title: 'Strict press', phases: ['set', 'press', 'lockout', 'lower'] },
};

// ---------- compositions ----------
/** Where a hang lift starts: the bar position when the upward drive begins. */
export type HangLevel = 'below-knee' | 'above-knee' | 'hip';
export type LiftStart = 'floor' | HangLevel;
export type Finish = 'squat' | 'power' | 'pull';
export type Move =
  | { type: 'lift'; lift: 'snatch' | 'clean'; start: LiftStart; finish: Finish }
  | { type: 'overhead-squat' }
  | { type: 'front-squat' }
  | { type: 'dip' }
  | { type: 'jerk'; style: 'split' | 'push' };
/** One to three movements done in a row without dropping the bar, repeated `repeats` times. */
export interface Composition { moves: Move[]; repeats: number }

export const START_LABEL: Record<LiftStart, string> = {
  floor: 'the floor', 'below-knee': 'below the knee', 'above-knee': 'above the knee', hip: 'the hip',
};
export const MAX_MOVES = 3;
export const MAX_REPEATS = 5;

export function moveFamily(m: Move): 'snatch' | 'clean' {
  if (m.type === 'lift') return m.lift;
  return m.type === 'overhead-squat' ? 'snatch' : 'clean';
}

export function moveTitle(m: Move): string {
  switch (m.type) {
    case 'overhead-squat': return 'Overhead squat';
    case 'front-squat': return 'Front squat';
    case 'dip': return 'Dip';
    case 'jerk': return m.style === 'split' ? 'Split jerk' : 'Push / power jerk';
    case 'lift': {
      const hang = m.start !== 'floor';
      const words = [hang ? 'hang' : '', m.finish === 'power' ? 'power' : '', m.lift, m.finish === 'pull' ? 'pull' : ''].filter(Boolean).join(' ');
      return words[0].toUpperCase() + words.slice(1) + (hang ? `, from ${START_LABEL[m.start]}` : '');
    }
  }
}

const endsInRack = (m: Move) => (m.type === 'lift' && m.lift === 'clean' && m.finish !== 'pull') || m.type === 'front-squat' || m.type === 'dip';
const endsOverhead = (m: Move) => (m.type === 'lift' && m.lift === 'snatch' && m.finish !== 'pull') || m.type === 'overhead-squat' || m.type === 'jerk';
const needsRack = (m: Move) => m.type === 'front-squat' || m.type === 'dip' || m.type === 'jerk';

/** Problems that make a composition impossible. Empty when it is fine. */
export function validateComposition(c: Composition): string[] {
  const errs: string[] = [];
  if (!c.moves.length) errs.push('Add at least one movement.');
  if (c.moves.length > MAX_MOVES) errs.push(`A composition has at most ${MAX_MOVES} movements.`);
  if (!(c.repeats >= 1 && c.repeats <= MAX_REPEATS)) errs.push(`Repeat the composition 1 to ${MAX_REPEATS} times.`);
  if (new Set(c.moves.map(moveFamily)).size > 1) {
    errs.push('Snatch and clean movements can’t be in the same composition: the grip is different.');
    return errs;
  }
  c.moves.forEach((m, k) => {
    const prev = c.moves[k - 1];
    if (!prev) return;
    if (needsRack(m) && !(endsInRack(prev) || prev.type === 'jerk')) {
      errs.push(`${moveTitle(m)} needs the bar on the shoulders: put it first, or after a clean, front squat, dip or jerk.`);
    }
    if (m.type === 'overhead-squat' && !endsOverhead(prev)) {
      errs.push('Overhead squat needs the bar overhead: put it first, or after a snatch or another overhead squat.');
    }
  });
  return errs;
}

// MediaPipe Pose landmark indices for each side of the body.
const CHAIN = {
  L: { ear: 7, sh: 11, el: 13, wr: 15, idx: 19, hip: 23, kn: 25, an: 27, heel: 29, toe: 31 },
  R: { ear: 8, sh: 12, el: 14, wr: 16, idx: 20, hip: 24, kn: 26, an: 28, heel: 30, toe: 32 },
} as const;
type Joint = keyof typeof CHAIN.L;
const JOINTS = Object.keys(CHAIN.L) as Joint[];
const NOSE = 0;

export interface Check {
  id: string;
  label: string;
  value: number;
  /** Human readable value, e.g. "131°" */
  display: string;
  status: Status;
  /** Frame index at which the check becomes known. Before that it is "waiting". */
  at: number;
  /** Frame that shows what was measured: the instant for point checks, the worst moment for range checks. */
  frame: number;
  cue: string;
  /** Why this matters, one or two sentences. */
  why: string;
  /** The pass/warn limits in words. */
  limit: string;
  basis: Basis;
  sources: SourceId[];
}

export interface Metric {
  id: string;
  label: string;
  value: number;
  display: string;
  /** Frame index from which the number is known. */
  at: number;
  /** Frame that shows what was measured, if different from `at`. */
  frame?: number;
  /** Reference value from the literature, if there is one. */
  ref?: string;
  refSource?: SourceId;
}

export interface Rep {
  index: number;
  /** What was lifted, e.g. "Hang power snatch, from above the knee". */
  title: string;
  /** The movement as entered in the composition (Olympic lifts only). */
  move?: Move;
  /** Which repeat of the composition (from 0) and which movement in it. */
  group: number;
  slot: number;
  /** Where the video doesn't look like what was entered. */
  warnings: string[];
  /** Phases this rep went through, in order. */
  phases: string[];
  start: number;
  end: number;
  /** Start frame of each phase, keyed by phase name. */
  marks: Record<string, number>;
  /** Peak bar speed of the main effort, used to compare reps. */
  peakSpeed: number;
  peakAt: number;
  metrics: Metric[];
  checks: Check[];
}

export interface Analysis {
  kind: 'press' | 'oly';
  /** The exercise or the composition, in words. */
  title: string;
  composition?: Composition;
  /** Problems with the clip as a whole, e.g. an entered movement that wasn't found. */
  warnings: string[];
  fps: number;
  n: number;
  duration: number;
  width: number;
  height: number;
  t: number[];
  valid: boolean[];
  side: 'L' | 'R';
  facing: 1 | -1; // +1: lifter faces +x (right side of the image)
  pxPerM: number;
  groundY: number; // px
  midfoot: number[]; // px x, per frame (smoothed)
  joints: Record<Joint | 'nose', Pt[]>;
  bar: Pt[];
  barH: number[]; // m, bar height above shoulder
  barFloor: number[]; // m, bar height above floor
  speed: number[]; // m/s, vertical bar speed (+ up)
  knee: number[]; // deg
  hipAng: number[]; // deg, shoulder-hip-knee
  hipH: number[]; // m above floor
  elbow: number[]; // deg
  torso: number[]; // deg from vertical, + = forward lean, - = leaning back
  forearm: number[]; // deg from vertical
  upperArm: number[]; // deg, upper arm elevation (0 = hanging, 90 = horizontal)
  barFwd: number[]; // m, + = bar in front of midfoot
  hipFwd: number[]; // m, hip offset from shoulder-ankle line (+ = hips forward, i.e. arching)
  chartLabel: string;
  chartVals: number[]; // m
  phase: string[]; // '' outside a rep
  repOf: number[]; // rep index "in focus" at each frame (-1 if no reps)
  reps: Rep[];
}

// ---------- numeric helpers ----------
export function gaussSmooth(a: number[], sigma: number): number[] {
  if (sigma < 0.3) return a.slice();
  const r = Math.ceil(sigma * 3);
  const k: number[] = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
  const out = new Array<number>(a.length);
  for (let i = 0; i < a.length; i++) {
    let s = 0;
    let w = 0;
    for (let j = -r; j <= r; j++) {
      const idx = i + j;
      if (idx < 0 || idx >= a.length) continue;
      s += a[idx] * k[j + r];
      w += k[j + r];
    }
    out[i] = s / w;
  }
  return out;
}

export function fillGaps(a: (number | null)[]): number[] {
  const out = new Array<number>(a.length);
  let last = -1;
  for (let i = 0; i < a.length; i++) {
    if (a[i] == null) continue;
    const v = a[i] as number;
    if (last === -1) for (let j = 0; j < i; j++) out[j] = v;
    else {
      const lv = a[last] as number;
      for (let j = last + 1; j < i; j++) out[j] = lv + ((v - lv) * (j - last)) / (i - last);
    }
    out[i] = v;
    last = i;
  }
  if (last === -1) return a.map(() => 0);
  for (let j = last + 1; j < a.length; j++) out[j] = a[last] as number;
  return out;
}

/**
 * Frames where the pose doesn't fit the lifter's body: the model briefly tracked something else (seen with
 * the Heavy model: torso and shins at half their length for 1–2 s while the lifter stood still). Seen from
 * the side, torso + thigh + shin keep their length, apart from slow camera zoom and some shortening of the
 * thigh in a deep squat (down to ≈ 0.67 of standing). A frame is dropped when that length is below 0.6 or
 * above 1.6 of its median over the surrounding 6 s, together with its neighbours while they stay off by
 * more than 20%. Dropped frames are filled from the frames around them.
 */
function plausibleFrames(track: PoseTrack, ids: Record<'sh' | 'hip' | 'kn' | 'an', number>): boolean[] {
  const { frames, fps } = track;
  const d = (lm: NonNullable<PoseTrack['frames'][number]['lm']>, a: number, b: number) => Math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y);
  const len = frames.map((f) => (f.lm ? d(f.lm, ids.sh, ids.hip) + d(f.lm, ids.hip, ids.kn) + d(f.lm, ids.kn, ids.an) : null));
  const w = Math.max(1, Math.round(fps * 3));
  const ratio = len.map((v, i) => {
    if (v == null) return 1;
    const ref = len.slice(Math.max(0, i - w), i + w + 1).filter((x): x is number => x != null);
    return v / Math.max(1, percentile(ref, 50));
  });
  const off = (r: number, k: number) => r < 1 / k || r > k;
  const good = frames.map((f) => f.lm != null);
  ratio.forEach((r, i) => {
    if (!off(r, 1.6) || !good[i]) return;
    good[i] = false;
    for (let j = i - 1; j >= 0 && good[j] && off(ratio[j], 1.25); j--) good[j] = false;
    for (let j = i + 1; j < frames.length && off(ratio[j], 1.25); j++) good[j] = false;
  });
  return good;
}

function deriv(a: number[], dt: number): number[] {
  const n = a.length;
  return a.map((_, i) => {
    if (n < 2) return 0;
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(n - 1, i + 1);
    return (a[i1] - a[i0]) / ((i1 - i0) * dt);
  });
}

/** Max over a window of ±w samples. */
function rollMax(a: number[], w: number): number[] {
  return a.map((_, i) => {
    let m = -Infinity;
    for (let k = Math.max(0, i - w); k <= Math.min(a.length - 1, i + w); k++) m = Math.max(m, a[k]);
    return m;
  });
}

export function percentile(a: number[], p: number): number {
  if (!a.length) return 0;
  const s = a.slice().sort((x, y) => x - y);
  const idx = Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))));
  return s[idx];
}
const median = (a: number[]) => percentile(a, 50);
const DEG = 180 / Math.PI;

/** Interior angle ABC in degrees. */
export function angle3(a: Pt, b: Pt, c: Pt): number {
  const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
  const d = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
  if (!d) return 180;
  return Math.acos(Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / d))) * DEG;
}

/** Signed angle of vector from->to relative to straight up (image y grows downward). */
function fromVertical(from: Pt, to: Pt, facing: number): number {
  return Math.atan2((to.x - from.x) * facing, from.y - to.y) * DEG;
}

const max = (a: number[]) => a.reduce((m, v) => (v > m ? v : m), -Infinity);
const min = (a: number[]) => a.reduce((m, v) => (v < m ? v : m), Infinity);
const argmax = (a: number[], s: number, e: number) => {
  let bi = s;
  for (let i = s; i <= e; i++) if (a[i] > a[bi]) bi = i;
  return bi;
};
const argmin = (a: number[], s: number, e: number) => {
  let bi = s;
  for (let i = s; i <= e; i++) if (a[i] < a[bi]) bi = i;
  return bi;
};

/** Index in [s, e] (clamped to the clip) where f(a[i]) is largest. */
function worst(a: number[], s: number, e: number, f: (v: number) => number = (v) => v) {
  s = Math.max(0, s);
  e = Math.min(a.length - 1, e);
  let bi = s;
  for (let i = s; i <= e; i++) if (f(a[i]) > f(a[bi])) bi = i;
  return bi;
}
const mid = (s: number, e: number) => Math.round((s + e) / 2);

function grade(value: number, pass: (v: number) => boolean, warn: (v: number) => boolean): Status {
  return pass(value) ? 'pass' : warn(value) ? 'warn' : 'fail';
}

interface CheckSpec {
  id: string;
  label: string;
  value: number;
  display: string;
  status: Status;
  at: number;
  /** Defaults to `at`. */
  frame?: number;
  ok: string;
  bad: string;
  why: string;
  limit: string;
  basis: Basis;
  sources: SourceId[];
}
function check(c: CheckSpec): Check {
  const { ok, bad, ...rest } = c;
  return { ...rest, frame: c.frame ?? c.at, cue: c.status === 'pass' ? ok : bad };
}

const deg = (v: number) => `${v.toFixed(0)}°`;
const cm = (m: number) => `${(m * 100).toFixed(0)} cm`;
const scm = (m: number) => `${m > 0 ? '+' : ''}${(m * 100).toFixed(0)} cm`;
const secs = (s: number) => `${s.toFixed(2)} s`;
const ms = (v: number) => `${v.toFixed(2)} m/s`;

// ---------- signals shared by the detectors ----------
interface Signals {
  n: number;
  fps: number;
  t: number[];
  heightM: number;
  facing: 1 | -1;
  pxPerM: number;
  sec: (s: number) => number;
  /** Clamped inclusive slice. */
  win: (a: number[], s: number, e: number) => number[];
  J: Record<Joint | 'nose', Pt[]>;
  bar: Pt[];
  barH: number[];
  barUp: number[];
  barFloor: number[];
  barX: number[]; // m, bar horizontal position along the facing direction
  speed: number[];
  knee: number[];
  kneeH: number[];
  hipAng: number[];
  hipH: number[];
  elbow: number[];
  torso: number[];
  forearm: number[];
  upperArm: number[];
  armFromDown: number[]; // deg, shoulder->bar angle from hanging straight down
  barFwd: number[]; // m, bar vs midfoot
  barBall: number[]; // m, bar vs ball of the foot
  barShoulder: number[]; // m, bar vs shoulder joint (+ = bar in front)
  barNeck: number[]; // m, bar vs ear (+ = bar in front of the ear)
  footOut: number[]; // m, how far the bar is outside the heel-to-toe span (0 = over the foot)
  hipFwd: number[];
  /** m, bar above the nose (+). The shoulder marker rides up with the arms overhead; the nose doesn't. */
  barNose: number[];
  /** m, horizontal distance between the two ankles (large in a split). */
  feetGap: number[];
  /** m, hip height when standing tall. */
  standHip: number;
  /** How sure the pose model is it sees a hand (0–1, best of both wrists, smoothed). The bar is read from the hands. */
  handVis: number[];
}

/** Below this hand visibility the bar position is mostly guessed: don't warn about where the bar was. */
const HANDS_SEEN = 0.4;

type Draft = Omit<Rep, 'index' | 'title' | 'phases' | 'group' | 'slot' | 'warnings' | 'move'> & {
  title?: string; phases?: string[]; warnings?: string[];
};

/** Contiguous stretches where the bar is overhead: enters above `hi`, ends once below `lo`. */
function overheadSegments(barH: number[], hi: number, lo: number): [number, number][] {
  const out: [number, number][] = [];
  const n = barH.length;
  let i = 0;
  while (i < n) {
    if (barH[i] <= hi) { i++; continue; }
    const a = i;
    let e = a;
    while (e < n - 1 && barH[e] > lo) e++;
    out.push([a, e]);
    i = e + 1;
  }
  return out;
}

/** From `from` (bar overhead and stable) find where the bar starts coming down and where it stops. */
function overheadTail(S: Signals, from: number, e: number) {
  const top = max(S.win(S.barH, from, e));
  let lowerStart = from;
  for (let k = e; k >= from; k--) if (S.barH[k] >= top - 0.03) { lowerStart = k; break; }
  let end = e;
  while (end < S.n - 1 && end - e < S.sec(1.5) && S.speed[end] < -0.08) end++;
  return { lowerStart, end };
}

/** Longest stretch (s) in [s, e] where the bar is essentially still. */
function stillTime(S: Signals, s: number, e: number): { time: number; from: number } {
  let best = 0, run = 0, from = s;
  const w = S.win(S.speed, s, e);
  w.forEach((v, k) => {
    run = Math.abs(v) < 0.06 ? run + 1 : 0;
    if (run > best) { best = run; from = s + k - run + 1; }
  });
  return { time: best / S.fps, from };
}

// ---------- shared checks ----------
function pressOutCheck(S: Signals, id: string, label: string, C: number, until: number): Check {
  const atCatch = S.elbow[C];
  const later = max(S.win(S.elbow, C, until));
  const pressOut = atCatch < 160 && later - atCatch > 10;
  return check({
    id, label, value: atCatch, display: deg(atCatch),
    status: pressOut ? 'fail' : grade(atCatch, (v) => v >= 165, (v) => v >= 155), at: until, frame: C,
    ok: 'Locked out as you land',
    bad: pressOut ? 'Press-out: elbows straighten after you land, a no-lift in competition' : 'Lock the elbows hard as you land',
    why: 'Competition rules forbid finishing the arm extension after reaching the bottom of the catch (press-out). Catching locked also gives a stable overhead structure.',
    limit: 'Pass ≥ 165° elbow when you land; fail if the elbows keep extending afterwards',
    basis: 'rule', sources: ['iwf'],
  });
}

function neckCheck(S: Signals, id: string, label: string, s: number, e: number): Check {
  const v = median(S.win(S.barNeck, s, e));
  return check({
    id, label, value: v, display: scm(v),
    status: grade(v, (x) => x >= -0.08 && x <= 0.03, (x) => x >= -0.12 && x <= 0.07), at: e, frame: mid(s, e),
    ok: 'Bar over the back of the neck',
    bad: v > 0 ? 'Bar in front of the head: push the head through the window' : 'Bar too far back: you risk losing it behind',
    why: 'With the bar over the back of the neck/top of the traps, the bar, shoulders and base of support line up and the overhead position is most stable.',
    limit: 'Pass: bar 0–8 cm behind the ear line (≤ 3 cm in front). Warn: up to 12 cm behind or 7 cm in front',
    basis: 'estimate', sources: ['everettNeck', 'everettSnatchOH'],
  });
}

/** Empty when the clip doesn't show the lifter standing with the bar (nothing to judge). */
function stillCheck(S: Signals, id: string, s: number, e: number): Check[] {
  if (e - s < S.sec(0.1)) return [];
  const { time: v, from } = stillTime(S, s, e);
  return [check({
    id, label: 'Motionless finish', value: v, display: `${v.toFixed(1)} s`,
    status: v >= 0.5 ? 'pass' : 'warn', at: e, frame: v > 0 ? from : s,
    ok: 'Still finish, ready for the down signal',
    bad: 'Show a still finish before dropping the bar',
    why: 'In competition the lift only counts once you are motionless with arms and legs extended and the referees signal "down". Practising a still finish builds that habit.',
    limit: 'Pass: bar still ≥ 0.5 s, otherwise a warning (rule requires stillness; the time is an app estimate)',
    basis: 'rule', sources: ['iwf'],
  })];
}

// ---------- overhead press family ----------
function detectPress(S: Signals, isPush: boolean): Draft[] {
  const { barH, knee, speed, t, sec, win } = S;
  const reps: Draft[] = [];
  const hMin = percentile(barH, 5), hMax = percentile(barH, 98);
  const range = hMax - hMin;
  if (range < 0.2) return reps;
  let prevEnd = 0;
  for (const [a, e] of overheadSegments(barH, hMin + 0.7 * range, hMin + 0.3 * range)) {
    if (a <= prevEnd && reps.length) continue;
    const peak = argmax(barH, a, e);
    const winStart = Math.max(prevEnd, a - sec(1.5));
    const dipBottom = argmin(knee, winStart, a);
    const standKnee = max(win(knee, Math.max(prevEnd, dipBottom - sec(1.5)), dipBottom));
    let dipStart = dipBottom;
    while (dipStart > winStart && knee[dipStart - 1] < standKnee - 1.5) dipStart--;
    // Press starts when the bar stops travelling down / is still, just before it rises.
    let pressStart = dipBottom;
    for (let k = a; k >= dipBottom; k--) if (speed[k] <= 0.03) { pressStart = k; break; }
    const top = barH[peak];
    let lockStart = peak;
    for (let k = a; k <= peak; k++) if (barH[k] >= top - 0.025) { lockStart = k; break; }
    const { lowerStart, end } = overheadTail(S, peak, e);

    const pressTime = Math.max(1 / S.fps, t[lockStart] - t[pressStart]);
    const peakSpeed = max(win(speed, pressStart, lockStart));
    const dipCm = Math.max(0, max(win(S.barUp, dipStart - sec(0.3), dipBottom)) - min(win(S.barUp, dipStart, pressStart + sec(0.1))));
    const hold = t[lowerStart] - t[lockStart];
    const lowering = t[end] - t[lowerStart];
    const avg = (S.barUp[lockStart] - S.barUp[pressStart]) / pressTime;
    const dk = knee[dipBottom];
    const metrics: Metric[] = [
      {
        id: 'dip-knee', label: isPush ? 'Dip depth, knee' : 'Knee angle', value: dk, display: deg(dk), at: pressStart, frame: dipBottom,
        ...(isPush ? { ref: 'study mean ≈ 122° (58° ± 9° flexion)', refSource: 'lake2014' as const } : {}),
      },
      ...(isPush ? [{ id: 'dip-bar', label: 'Dip depth, bar', value: dipCm, display: cm(dipCm), at: pressStart, frame: dipBottom }] : []),
      { id: 'press-time', label: 'Press time', value: pressTime, display: `${pressTime.toFixed(1)} s`, at: lockStart },
      { id: 'peak-speed', label: 'Peak speed', value: peakSpeed, display: ms(peakSpeed), at: lockStart, frame: worst(speed, pressStart, lockStart) },
      { id: 'avg-up', label: 'Avg speed up', value: avg, display: ms(avg), at: lockStart },
      { id: 'hold', label: 'Hold at the top', value: hold, display: `${hold.toFixed(1)} s`, at: lowerStart, frame: lockStart },
      { id: 'lowering', label: 'Lowering time', value: lowering, display: `${lowering.toFixed(1)} s`, at: end },
    ];

    const startBar = S.barFwd[dipStart];
    const forearmRack = median(win(S.forearm, dipStart - sec(0.3), pressStart));
    const dipTorso = max(win(S.torso, dipStart, pressStart).map(Math.abs));
    const pathDev = max(win(S.barFwd, pressStart, lockStart).map(Math.abs));
    const lockElbow = max(win(S.elbow, lockStart, lowerStart));
    const lockSh = median(win(S.barShoulder, lockStart, lowerStart));
    const lockBar = median(win(S.barFwd, lockStart, lowerStart));
    const leanBack = Math.max(0, -min(win(S.torso, lockStart, lowerStart)));
    const arch = max(win(S.hipFwd, pressStart, lowerStart)) - S.hipFwd[dipStart];

    const checks: Check[] = [
      check({
        id: 'start-midfoot', label: 'Bar over midfoot at the start', value: startBar, display: cm(Math.abs(startBar)),
        status: grade(Math.abs(startBar), (v) => v <= 0.04, (v) => v <= 0.08), at: pressStart, frame: dipStart,
        ok: 'Balanced start over midfoot', bad: startBar > 0 ? 'Bar starts in front of midfoot' : 'Bar starts behind midfoot',
        why: 'The press starts balanced when the bar, shoulder blades and midfoot are in one vertical line.',
        limit: 'Pass ≤ 4 cm from midfoot, warn ≤ 8 cm', basis: 'estimate', sources: ['ssPress'],
      }),
      check({
        id: 'forearm', label: 'Forearm vertical in the rack', value: forearmRack, display: deg(forearmRack),
        status: grade(forearmRack, (v) => v <= 15, (v) => v <= 25), at: pressStart, frame: dipStart,
        ok: 'Forearms stacked under the bar', bad: 'Stack the forearms vertically under the bar',
        why: 'Vertical forearms push straight up into the bar. Forearms tilted back leak force forward. This is a common coaching convention, not a measured standard.',
        limit: 'Pass ≤ 15° from vertical, warn ≤ 25°', basis: 'estimate', sources: [],
      }),
      ...(isPush
        ? [
            check({
              id: 'torso-dip', label: 'Torso vertical in the dip', value: dipTorso, display: deg(dipTorso),
              status: grade(dipTorso, (v) => v <= 8, (v) => v <= 15), at: pressStart, frame: worst(S.torso, dipStart, pressStart, Math.abs),
              ok: 'Torso stays vertical', bad: 'Torso tips forward in the dip: knees forward, chest tall',
              why: 'If the torso tips forward in the dip, the drive sends the bar forward instead of up. Coaches warn that too deep or unbalanced a dip costs position and balance.',
              limit: 'Pass ≤ 8°, warn ≤ 15°', basis: 'estimate', sources: ['catalystDip'],
            }),
            check({
              id: 'dip-depth', label: 'Dip depth, knee', value: dk, display: deg(dk),
              status: grade(dk, (v) => v >= 110 && v <= 150, (v) => v >= 100 && v <= 160), at: pressStart, frame: dipBottom,
              ok: 'Dip depth in range', bad: dk > 150 ? 'Dip a bit deeper for more leg drive' : 'Dip too deep: keep it short and sharp',
              why: 'Measured push presses averaged about 58° of knee bend (knee ≈ 122°). Much shallower gives little leg drive; much deeper is slow to reverse.',
              limit: 'Pass 110–150° knee angle, warn 100–160°', basis: 'research', sources: ['lake2014'],
            }),
          ]
        : [
            check({
              id: 'legs', label: 'Legs locked, no dip', value: dk, display: deg(dk),
              status: grade(dk, (v) => v >= 165, (v) => v >= 155), at: pressStart, frame: dipBottom,
              ok: 'No leg drive, strict', bad: 'Knees bent: this turns into a push press',
              why: 'A strict press uses no leg drive by definition.',
              limit: 'Pass ≥ 165° knee, warn ≥ 155°', basis: 'estimate', sources: [],
            }),
          ]),
      check({
        id: 'path', label: 'Bar path stays over midfoot', value: pathDev, display: cm(pathDev),
        status: grade(pathDev, (v) => v <= 0.06, (v) => v <= 0.1), at: lockStart, frame: worst(S.barFwd, pressStart, lockStart, Math.abs),
        ok: 'Vertical bar path', bad: 'Bar drifts away from midfoot: keep it close to the face',
        why: 'A vertical bar path over midfoot is the shortest, most balanced path. Presses that fail but were not simply too heavy usually fail because the bar drifted forward.',
        limit: 'Pass: within 6 cm of midfoot throughout, warn ≤ 10 cm', basis: 'estimate', sources: ['ssPress'],
      }),
      check({
        id: 'elbow-lock', label: 'Elbow lockout', value: lockElbow, display: deg(lockElbow),
        status: grade(lockElbow, (v) => v >= 165, (v) => v >= 155), at: lowerStart, frame: worst(S.elbow, lockStart, lowerStart),
        ok: 'Full elbow lockout', bad: 'Finish the lockout: straighten the elbows',
        why: 'A rep is complete when the elbows are locked. Soft elbows leave the load on the triceps instead of the skeleton.',
        limit: 'Pass ≥ 165°, warn ≥ 155°', basis: 'estimate', sources: [],
      }),
      check({
        id: 'bar-shoulder', label: 'Bar over shoulder at the top', value: lockSh, display: cm(Math.abs(lockSh)),
        status: grade(Math.abs(lockSh), (v) => v <= 0.04, (v) => v <= 0.08), at: lowerStart, frame: mid(lockStart, lowerStart),
        ok: 'Bar stacked over the shoulder joint', bad: lockSh > 0 ? 'Bar in front of the shoulder: get under it, head through' : 'Bar behind the shoulder',
        why: 'At lockout the bar, shoulder joint and midfoot should be in one vertical line. Then there is no lever arm and the bar balances on the skeleton.',
        limit: 'Pass ≤ 4 cm, warn ≤ 8 cm', basis: 'estimate', sources: ['ssPress'],
      }),
      check({
        id: 'bar-midfoot', label: 'Bar over midfoot at the top', value: lockBar, display: cm(Math.abs(lockBar)),
        status: grade(Math.abs(lockBar), (v) => v <= 0.05, (v) => v <= 0.1), at: lowerStart, frame: mid(lockStart, lowerStart),
        ok: 'Bar balanced over midfoot', bad: lockBar > 0 ? 'Bar finishes in front of midfoot' : 'Bar finishes behind midfoot',
        why: 'The balance point is over midfoot. If the bar finishes off it, you have to fight to hold it.',
        limit: 'Pass ≤ 5 cm, warn ≤ 10 cm', basis: 'estimate', sources: ['ssPress'],
      }),
      check({
        id: 'lean-back', label: 'Torso vertical at the top', value: leanBack, display: deg(leanBack),
        status: grade(leanBack, (v) => v <= 8, (v) => v <= 15), at: lowerStart, frame: worst(S.torso, lockStart, lowerStart, (v) => -v),
        ok: 'Stacked at the top', bad: 'Still leaning back at lockout: get under the bar',
        why: 'Leaning back to get the bar past the face is normal, but at lockout you should be back under the bar with the torso vertical.',
        limit: 'Pass ≤ 8° lean-back at lockout, warn ≤ 15°', basis: 'estimate', sources: ['ssPress'],
      }),
      check({
        id: 'arch', label: 'Hips stay under you (low back)', value: arch, display: cm(Math.max(0, arch)),
        status: grade(arch, (v) => v <= 0.03, (v) => v <= 0.06), at: lowerStart, frame: worst(S.hipFwd, pressStart, lowerStart),
        ok: 'Ribs down, hips under you', bad: 'Hips push forward: ribs down, squeeze glutes',
        why: 'Hips sliding forward of the shoulder–ankle line usually means the lower back is over-arching. This is an indirect proxy because the camera can’t see the spine.',
        limit: 'Pass ≤ 3 cm forward hip shift, warn ≤ 6 cm', basis: 'estimate', sources: [],
      }),
    ];
    const set = isPush ? 'dip' : 'set';
    reps.push({
      start: dipStart, end, marks: { [set]: dipStart, press: pressStart, lockout: lockStart, lower: lowerStart },
      peakSpeed, peakAt: lockStart, metrics, checks,
    });
    prevEnd = end;
  }
  return reps;
}

// ---------- olympic lifts ----------
// The lifter enters what they did (the composition); the detectors only find where each movement happens,
// in order, and warn when the video doesn't look like the entry.
interface Pull {
  L: number; // lift-off (floor) or start of the upward drive (hang)
  K: number; // bar passes the knee (= L when the hang starts above the knee)
  E: number; // full extension (end of second pull)
  top: number; // bar at its highest after the drive
  /** As entered; set for lifts from the hang. */
  hang?: HangLevel;
  /** Hang lifts: frame where the bar starts coming down from standing into the hang, if seen. */
  set?: number;
}

/** Bar on the floor: plates are 45 cm across, so the bar rests ≈ 22.5 cm up. */
const FLOOR_BAR = 0.3;
/** Power catch: hip joint at least this far above the knee joint (≈ hip crease above the top of the knee). */
const POWER_HIP_OVER_KNEE = 0.06;

/**
 * The next upward drive of the bar from below the hips, from `from` on: bar speed over `minSpeed` while the
 * bar is still low, rising above standing hip height. A deadlift up to the hang doesn't get that high.
 */
function findDrive(S: Signals, from: number): { f: number; top: number } | null {
  for (const minSpeed of [1.0, 0.7]) {
    for (let f = Math.max(0, from); f < S.n; f++) {
      if (S.speed[f] < minSpeed || S.barFloor[f] > S.hipH[f] + 0.2) continue;
      const top = argmax(S.barFloor, f, Math.min(S.n - 1, f + S.sec(0.8)));
      if (S.barFloor[top] >= S.standHip) return { f, top };
      f = top;
    }
  }
  return null;
}

/**
 * The pull whose fast drive passes `f` and peaks at `top`: walks back from `f` to where the bar was lowest and
 * still. Starting from the drive, not the top, keeps a tracking glitch higher up (hands lost in the turnover,
 * the bar seeming to drop 50 cm for a frame) from being taken for the start.
 */
function findPull(S: Signals, from: number, f: number, top: number, start: LiftStart): Pull {
  let lowest = S.barFloor[f];
  let k = f;
  while (k > from && S.barFloor[k - 1] <= lowest + 0.03) {
    k--;
    lowest = Math.min(lowest, S.barFloor[k]);
  }
  const restStart = k;
  let L = f;
  for (let j = f; j >= restStart; j--) if (S.barFloor[j] <= lowest + 0.015) { L = j; break; }
  // Lift-off is the last moment the bar was still before the drive. (With a moving camera a resting bar can
  // seem to creep up a few cm, so its lowest point can come well before the real lift-off.)
  let drive = L;
  while (drive < top && S.speed[drive] < 0.4) drive++;
  for (let j = drive; j > L; j--) if (S.speed[j] <= 0.1) { L = j; break; }
  L = Math.min(L, top - 2);

  const ext = S.hipAng.map((h, i) => h + S.knee[i]);
  let K = L;
  if (start === 'floor' || start === 'below-knee') {
    K = L + 1;
    for (let j = L; j < top; j++) if (S.barFloor[j] >= S.kneeH[j]) { K = Math.max(L + 1, j); break; }
  }
  const E = Math.max(K, argmax(ext, K, top - 1));
  if (start === 'floor') return { L, K, E, top };

  // The hang phase starts the last time the lifter stood tall (legs and hips straight) before the drive.
  let set: number | undefined;
  const lim = Math.max(from, L - S.sec(6));
  for (let q = L - S.sec(0.2); q >= lim; q--) {
    if (S.knee[q] >= 160 && S.hipAng[q] >= 160) { set = q; break; }
  }
  return { L, K, E, top, hang: start, set };
}

/** Where the bar seems to start, and whether that clearly contradicts the entered start. */
function startMismatch(S: Signals, L: number, start: LiftStart): LiftStart | null {
  const b = S.barFloor[L], kn = S.kneeH[L];
  const thigh = Math.max(0.1, S.hipH[L] - kn);
  const pos = (b - kn) / thigh; // 0 at the knee, 1 at the hip
  const floor = b <= FLOOR_BAR || b < kn - 0.22;
  const seen: LiftStart = floor ? 'floor' : b - kn < -0.03 ? 'below-knee' : pos < 0.7 ? 'above-knee' : 'hip';
  // Only warn with a clear margin past the boundary: the bar position is estimated from the hands.
  const clash =
    start === 'floor' ? !(b <= FLOOR_BAR + 0.08 || b < kn - 0.15)
      : floor ? true
        : start === 'below-knee' ? b - kn > 0.05
          : start === 'above-knee' ? b - kn < -0.08 || pos > 0.9
            : pos < 0.45;
  return clash && seen !== start ? seen : null;
}

/** Phase marks for the pull part of a rep, and where the rep starts. */
function pullMarks(p: Pull): { start: number; marks: Record<string, number> } {
  if (!p.hang) return { start: p.L, marks: { 'pull 1': p.L, 'pull 2': p.K } };
  const marks: Record<string, number> = {};
  if (p.set != null && p.set < p.L) marks.hang = p.set;
  if (p.hang === 'below-knee' && p.K > p.L) {
    marks['pull 1'] = p.L;
    marks['pull 2'] = p.K;
  } else marks['pull 2'] = p.L;
  return { start: marks.hang ?? p.L, marks };
}

function isPower(S: Signals, C: number) {
  return S.hipH[C] - S.kneeH[C] >= POWER_HIP_OVER_KNEE;
}

/** Checks + metrics shared by the snatch and the clean pull. For a pull with no catch, `C` is the bar's top. */
function pullAnalysis(S: Signals, p: Pull, C: number, prefix: string, name: string, isSnatch: boolean, finish: Finish) {
  const { L, K, E } = p;
  const P = (s: string) => `${name}: ${s}`;
  const startBall = S.barBall[L];
  const armStart = S.armFromDown[L];
  const shAtKnee = -S.barShoulder[K]; // + = shoulders in front of the bar
  const backChange = S.torso[K] - S.torso[L]; // + = torso became more horizontal (hips rose first)
  const dx1 = S.barX[K] - S.barX[L]; // - = toward the lifter
  const drift = max(S.win(S.barX, K, E).map((x) => x - S.barX[K]));
  const shAtTop = -S.barShoulder[E];
  const ext = Math.min(max(S.win(S.hipAng, K, Math.min(S.n - 1, E + S.sec(0.1)))), max(S.win(S.knee, K, Math.min(S.n - 1, E + S.sec(0.1)))) + 5);
  const loop = max(S.win(S.barX, E, C).map((x) => x - S.barX[E]));
  const floor = !p.hang;
  // Checks about the first pull need the bar to pass the knee on the way up.
  const firstPull = floor || p.hang === 'below-knee';
  const shAtHang = -S.barShoulder[L];
  const hangBal = S.barFwd[L];
  // Graded by what was entered: power catches get the power checks, pulls skip everything about a catch.
  const power = finish === 'power';
  const pull = finish === 'pull';
  // Elite reference values come from competition snatches: from the floor, squat catch.
  const refs = isSnatch && floor && finish === 'squat';
  // Early arm bend: how far the elbows close after their straightest moment, before full extension.
  // (In a side view the plates often hide the hands in the hang, so the elbow reading there is noisy;
  // the straightest moment is the reliable one.)
  const straightest = argmax(S.elbow, L, Math.max(L, E - S.sec(0.07)));
  const bendTo = Math.max(straightest, E - S.sec(0.07));
  const armBendAt = argmin(S.elbow, straightest, bendTo);
  const armBend = S.elbow[armBendAt];

  const checks: Check[] = [
    ...(p.hang ? [check({
      id: `${prefix}hang`, label: P('shoulders over the bar in the hang'), value: shAtHang, display: scm(shAtHang),
      status: grade(shAtHang, (v) => v >= -0.02 && v <= 0.15, (v) => v >= -0.05 && v <= 0.2), at: L,
      ok: 'Balanced hang position', bad: shAtHang < 0 ? 'Shoulders behind the bar in the hang: push the hips back, shoulders over the bar' : 'Shoulders far in front of the bar: weight drifts to the toes',
      why: 'Above the knee the shoulders stay slightly in front of the bar until mid-thigh, never behind it. Starting the hang with them behind the bar skips the position the second pull is built from.',
      limit: 'Pass: shoulder 2 cm behind to 15 cm in front of the bar, warn −5 to +20 cm', basis: 'estimate', sources: ['everettOver'],
    }), check({
      id: `${prefix}hang-balance`, label: P('balanced over the feet in the hang'), value: hangBal, display: scm(hangBal),
      status: grade(Math.abs(hangBal), (v) => v <= 0.06, (v) => v <= 0.1), at: L,
      ok: 'Weight over the middle of the foot', bad: hangBal > 0 ? 'Bar and weight drift toward the toes in the hang: sit the hips back' : 'Weight back on the heels in the hang: shoulders over the bar',
      why: 'From the hang there is no first pull to fix your balance: whatever position you start the drive in is the one the bar leaves from. Start with the bar over the middle of the foot.',
      limit: 'Pass: bar within 6 cm of midfoot when the drive starts, warn ≤ 10 cm', basis: 'estimate', sources: [],
    })] : []),
    // A pull is all about the extension, so the arms stay long in pulls from the floor too.
    ...(p.hang || pull ? [check({
      id: `${prefix}hang-arms`, label: P('arms long until full extension'), value: armBend, display: deg(armBend),
      status: grade(armBend, (v) => v >= 160, (v) => v >= 150), at: E, frame: armBendAt,
      ok: 'Arms stay long, legs and hips do the work', bad: 'Early arm bend: keep the arms long until the hips and knees finish',
      why: 'Bending the arms before full extension is the most common hang and pull fault: it cuts the leg drive short and pulls the bar forward. The arms only pull you under after the extension.',
      limit: 'Pass: elbows ≥ 160° from the start to full extension, warn ≥ 150°', basis: 'estimate', sources: ['everettOver'],
    })] : []),
    ...(floor ? [check({
      id: `${prefix}start`, label: P('bar over balls of the feet'), value: startBall, display: cm(Math.abs(startBall)),
      status: grade(Math.abs(startBall), (v) => v <= 0.05, (v) => v <= 0.09), at: K, frame: L,
      ok: 'Bar starts over the balls of the feet', bad: startBall > 0 ? 'Bar starts too far out: bring it over the balls of the feet' : 'Bar starts too close: set it over the balls of the feet',
      why: 'The bar starts roughly over the balls of the feet and moves back slightly as it leaves the floor. Starting too far out pulls you forward.',
      limit: 'Pass ≤ 5 cm from the ball of the foot, warn ≤ 9 cm (foot landmarks are approximate)', basis: 'estimate', sources: ['everettStart'],
    }),
    check({
      id: `${prefix}arms`, label: P('arms vertical at the start'), value: armStart, display: deg(armStart),
      status: grade(armStart, (v) => v <= 12, (v) => v <= 20), at: K, frame: L,
      ok: 'Arms vertical, shoulders just over the bar', bad: 'Arms angled at the start: set the shoulders over the bar',
      why: 'Seen from the side, the arms are vertical at the start, which puts the shoulder joint over the bar and the front of the shoulders slightly ahead of it.',
      limit: 'Pass ≤ 12° from vertical, warn ≤ 20°', basis: 'estimate', sources: ['everettStart'],
    })] : []),
    ...(firstPull ? [check({
      id: `${prefix}shoulders`, label: P('shoulders over the bar at the knee'), value: shAtKnee, display: scm(shAtKnee),
      status: grade(shAtKnee, (v) => v >= -0.02 && v <= 0.1, (v) => v >= -0.05 && v <= 0.15), at: K,
      ok: 'Shoulders over the bar', bad: shAtKnee < 0 ? 'Shoulders behind the bar too early: stay over it until mid-thigh' : 'Shoulders far in front: hips rose too fast',
      why: 'The shoulder should stay about above the bar until the knee and slightly in front of it until mid-thigh, never behind. Opening the hips early costs the second pull.',
      limit: 'Pass: shoulder 2 cm behind to 10 cm in front of the bar, warn −5 to +15 cm', basis: 'estimate', sources: ['everettOver'],
    }),
    check({
      id: `${prefix}back`, label: P('back angle held off the floor'), value: backChange, display: deg(Math.abs(backChange)),
      status: grade(Math.abs(backChange), (v) => v <= 6, (v) => v <= 12), at: K,
      ok: 'Back angle held, legs do the work', bad: backChange > 0 ? 'Hips shoot up first: push the floor away with the legs' : 'Chest rising too early: keep the back angle to the knee',
      why: 'Off the floor, stand up with the legs without significantly changing the angle of the back. If the hips rise first, the load goes onto the back and the bar swings out.',
      limit: 'Pass ≤ 6° change from lift-off to the knee, warn ≤ 12°', basis: 'estimate', sources: ['everettOver', 'everettStart'],
    })] : []),
    ...(floor ? [check({
      id: `${prefix}toward`, label: P('bar moves toward you off the floor'), value: dx1, display: scm(dx1),
      status: grade(dx1, (v) => v <= 0.005, (v) => v <= 0.03), at: K,
      ok: 'Bar sweeps back toward you', bad: 'Bar drifts away off the floor: push the knees back, lats on',
      why: 'In elite lifters the bar moves back toward the lifter in the first pull, typically 4–6 cm. A bar drifting forward has to be pulled back later or lost in front.',
      limit: 'Pass: bar moves back or straight up, warn ≤ 3 cm forward', basis: 'research', sources: ['musser2014'],
    })] : []),
    check({
      id: `${prefix}close`, label: P('bar stays close to mid-thigh'), value: drift, display: cm(Math.max(0, drift)),
      status: grade(drift, (v) => v <= 0.04, (v) => v <= 0.08), at: E, frame: worst(S.barX, K, E),
      ok: 'Bar stays close', bad: 'Bar swings away above the knee: keep it on the thighs',
      why: 'Keeping the bar close through the transition lets the hips meet the bar instead of chasing it.',
      limit: 'Pass ≤ 4 cm forward drift between knee and full extension, warn ≤ 8 cm', basis: 'estimate', sources: [],
    }),
    check({
      id: `${prefix}behind`, label: P('shoulders behind the bar at the top'), value: shAtTop, display: scm(shAtTop),
      status: grade(shAtTop, (v) => v <= 0, (v) => v <= 0.03), at: E,
      ok: 'Finished the pull behind the bar', bad: 'Still over the bar at the top: finish the extension, shoulders back',
      why: 'The shoulders do and must move behind the bar at the top of the pull. That is the final extension that drives the bar up.',
      limit: 'Pass: shoulders level with or behind the bar at full extension, warn ≤ 3 cm in front', basis: 'estimate', sources: ['everettOver'],
    }),
    check({
      id: `${prefix}ext`, label: P('full hip and knee extension'), value: ext, display: deg(ext),
      status: grade(ext, (v) => v >= 168, (v) => v >= 158), at: E, frame: E,
      ok: 'Full extension', bad: 'Cutting the pull short: extend hips and knees fully',
      why: 'Pulling under before the hips and knees are extended leaves bar speed and height on the table.',
      limit: 'Pass ≥ 168°, warn ≥ 158° (hip and knee)', basis: 'estimate', sources: [],
    }),
    ...(pull ? [] : [check({
      id: `${prefix}loop`, label: P('bar loop after extension'), value: loop, display: cm(Math.max(0, loop)),
      status: grade(loop, (v) => v <= 0.08, (v) => v <= 0.14), at: C, frame: worst(S.barX, E, C),
      ok: 'Tight bar path', bad: 'Bar loops forward: the hips are banging it away',
      why: 'Some forward bar travel after hip contact is normal, but a big loop means chasing the bar forward in the catch.',
      limit: 'Pass ≤ 8 cm forward after extension, warn ≤ 14 cm', basis: 'estimate', sources: [],
    })]),
  ];

  const peakSpeed = max(S.win(S.speed, K, C));
  const topI = argmax(S.barFloor, E, Math.min(S.n - 1, C + S.sec(0.2)));
  const topH = S.barFloor[topI];
  const drop = Math.max(0, topH - S.barFloor[C]);
  const back = Math.max(0, max(S.win(S.barX, E, C)) - S.barX[C]);
  if (power) {
    const kneeC = S.knee[C];
    const torsoC = S.torso[C];
    checks.push(
      check({
        id: `${prefix}power-knees`, label: P('power: sit into the catch'), value: kneeC, display: deg(kneeC),
        status: grade(kneeC, (v) => v <= 145, (v) => v <= 160), at: C, frame: C,
        ok: 'Received in a partial squat', bad: 'Stiff-legged catch: pull under and bend the knees to meet the bar',
        why: 'A power lift is still pulled under: you meet the bar in a partial squat, above parallel. Catching with nearly straight legs means you only pulled the bar up, so it crashes onto you and you lose the chance to save a heavier lift.',
        limit: 'Pass: knee ≤ 145° at the bottom of the catch, warn ≤ 160°', basis: 'estimate', sources: [],
      }),
      ...(isSnatch ? [check({
        id: `${prefix}power-torso`, label: P('power: torso upright in the catch'), value: torsoC, display: deg(torsoC),
        status: grade(torsoC, (v) => v <= 30, (v) => v <= 40), at: C, frame: C,
        ok: 'Upright partial squat under the bar', bad: 'Folding forward in the catch: chest up, hips under the bar',
        why: 'In a power catch there is little depth to absorb the bar, so the hips must stay under it. Folding forward pushes the bar out in front of the base.',
        limit: 'Pass ≤ 30° forward lean, warn ≤ 40°', basis: 'estimate', sources: ['everettSnatchOH'],
      })] : []),
    );
  }

  const metrics: Metric[] = [
    {
      id: `${prefix}peak`, label: `${name} peak speed`, value: peakSpeed, display: ms(peakSpeed), at: C, frame: worst(S.speed, K, C),
      ...(refs ? { ref: 'elite ≈ 1.9 m/s at max loads', refSource: 'nagao2019' as const } : {}),
    },
    {
      id: `${prefix}height`, label: `${name} bar height`, value: topH, display: `${cm(topH)} · ${((100 * topH) / S.heightM).toFixed(0)}%`, at: C, frame: topI,
      ...(refs ? { ref: 'elite men ≈ 1.31 m', refSource: 'nagao2019' as const } : {}),
    },
    ...(floor ? [{
      id: `${prefix}dx1`, label: 'Bar shift off the floor', value: dx1, display: scm(dx1), at: K,
      ...(refs ? { ref: 'elite ≈ −4 to −6 cm (toward lifter)', refSource: 'musser2014' as const } : {}),
    }] : []),
    ...(p.hang ? [{
      id: `${prefix}hang-pos`, label: `Hang bar height (${START_LABEL[p.hang]})`, value: S.barFloor[L],
      display: cm(S.barFloor[L]), at: L,
    }] : []),
    ...(pull ? [] : [
      {
        id: `${prefix}drop`, label: 'Drop into the catch', value: drop, display: cm(drop), at: C, frame: topI,
        ...(refs ? { ref: 'elite ≈ 17 cm', refSource: 'nagao2019' as const } : {}),
      },
      {
        id: `${prefix}back`, label: 'Bar back into the catch', value: back, display: cm(back), at: C,
        ...(refs ? { ref: 'elite ≈ 11 cm', refSource: 'nagao2019' as const } : {}),
      },
      { id: `${prefix}under`, label: 'Pull under time', value: S.t[C] - S.t[E], display: secs(S.t[C] - S.t[E]), at: C },
      { id: `${prefix}catch-knee`, label: 'Catch knee angle', value: S.knee[C], display: deg(S.knee[C]), at: C },
      {
        id: `${prefix}catch-depth`, label: `Catch: hip vs knee (${isPower(S, C) ? 'power' : 'squat'})`, value: S.hipH[C] - S.kneeH[C],
        display: scm(S.hipH[C] - S.kneeH[C]), at: C,
        ref: `power if hip ≥ ${(POWER_HIP_OVER_KNEE * 100).toFixed(0)} cm above knee (thighs above parallel)`,
      },
    ]),
  ];
  return { checks, metrics, peakSpeed };
}

function recoveryCheck(S: Signals, id: string, label: string, s: number, e: number): Check {
  const v = max(S.win(S.barX, s, e)) - min(S.win(S.barX, s, e));
  return check({
    id, label, value: v, display: cm(v),
    status: grade(v, (x) => x <= 0.06, (x) => x <= 0.12), at: e, frame: worst(S.barX, s, e, (x) => Math.abs(x - S.barX[s])),
    ok: 'Bar stays still on the way up', bad: 'Bar wanders in the recovery: brace and stand straight up',
    why: 'In a controlled recovery the bar stays over the base. Large horizontal movement means you’re chasing balance.',
    limit: 'Pass ≤ 6 cm horizontal bar travel, warn ≤ 12 cm', basis: 'estimate', sources: [],
  });
}


/** Lowest point of `a` from `from`, stopping once it has clearly come back up (a bounce in the hole is allowed). */
function settleMin(a: number[], from: number, to: number, rebound: number): number {
  let m = from;
  for (let k = from; k <= to; k++) {
    if (a[k] < a[m]) m = k;
    else if (a[k] > a[m] + rebound) break;
  }
  return m;
}

/** First frame after `from` where the hips are most of the way back up to standing height `stand`. */
function standUp(S: Signals, from: number, limit: number, stand = S.standHip): number {
  const target = S.hipH[from] + Math.max(0.03, 0.75 * (stand - S.hipH[from]));
  for (let k = from + 1; k <= limit; k++) if (S.hipH[k] >= target) return k;
  return Math.max(from + 1, limit);
}

/** The bar coming down at the end of a movement (to the floor, the hips or the rack). */
function lowering(S: Signals, from: number, limit: number): { lowerStart: number; end: number } | null {
  if (limit <= from + 1) return null;
  const ref = max(S.win(S.barFloor, from, Math.min(limit, from + S.sec(0.3))));
  let k = from;
  while (k <= limit && S.barFloor[k] >= ref - 0.3) k++;
  if (k > limit) return null;
  let s = k;
  while (s > from + 1 && S.speed[s - 1] < -0.1) s--;
  let end = k;
  while (end < limit && end - k < S.sec(1.5) && S.speed[end] < -0.08) end++;
  return { lowerStart: s, end };
}

/** One movement found in the clip. `build` gets the last frame before the next movement. */
interface Found {
  start: number;
  /** Where the search for the next movement begins. */
  ready: number;
  /** lower: look for the bar coming down after this movement. */
  build: (limit: number, lower: boolean) => Draft;
}

const liftTime = (S: Signals, from: number, to: number, hang: boolean): Metric => ({
  id: 'lift-time', label: hang ? 'Hang to standing' : 'Floor to standing', value: S.t[to] - S.t[from], display: secs(S.t[to] - S.t[from]), at: to,
});

function findLift(S: Signals, m: Extract<Move, { type: 'lift' }>, from: number): Found | null {
  const d = findDrive(S, from);
  if (!d) return null;
  const p = findPull(S, from, d.f, d.top, m.start);
  const isSnatch = m.lift === 'snatch';
  const prefix = isSnatch ? '' : 'clean-';
  const name = isSnatch ? 'Pull' : 'Clean';
  const pm = pullMarks(p);
  const warnings: string[] = [];
  const handsSeen = median(S.win(S.handVis, p.L - S.sec(0.15), p.L + S.sec(0.15))) >= HANDS_SEEN;
  const seen = handsSeen ? startMismatch(S, p.L, m.start) : null;
  if (seen) warnings.push(`Entered from ${START_LABEL[m.start]}, but the bar seems to start from ${START_LABEL[seen]}.`);

  if (m.finish === 'pull') {
    // A pull ends once the bar has come back down and stopped.
    let end = p.top;
    while (end < S.n - 1 && end - p.top < S.sec(3) && !(S.barFloor[end] < S.barFloor[p.top] - 0.1 && S.speed[end] > -0.08)) end++;
    return {
      start: pm.start, ready: end,
      build: (limit) => {
        const pa = pullAnalysis(S, p, p.top, prefix, name, isSnatch, 'pull');
        return {
          start: pm.start, end: Math.max(p.top + 1, Math.min(end, limit)), marks: { ...pm.marks, lower: p.top },
          peakSpeed: pa.peakSpeed, peakAt: p.top, metrics: pa.metrics, checks: pa.checks, warnings,
        };
      },
    };
  }

  // The hips can still be rising (up on the toes) just after full extension: look for the catch from
  // their highest point, or the search stops before it starts.
  const hipTop = argmax(S.hipH, p.E, Math.min(S.n - 1, p.E + S.sec(0.3)));
  const C = settleMin(S.hipH, hipTop, Math.min(S.n - 1, hipTop + S.sec(2)), 0.08);
  const St = standUp(S, C, Math.min(S.n - 1, C + S.sec(6)));
  // The hip joint marker sits above the hip crease, so in a deep squat it can read level with the knee:
  // the knee angle settles it.
  const depth = S.hipH[C] - S.kneeH[C];
  const kneeC = S.knee[C];
  if (m.finish === 'power' && (depth < 0 || kneeC < 75)) warnings.push('Entered a power catch, but you went below parallel: this looks like a squat catch.');
  if (m.finish === 'squat' && depth > 0.12 && kneeC > 90) warnings.push('Entered a squat catch, but the hips stayed well above the knees: this looks like a power catch.');
  return {
    start: pm.start, ready: St,
    build: (limit, lower) => {
      const low = lower ? lowering(S, St, limit) : null;
      const end = Math.max(St + 1, low ? low.end : Math.min(limit, St + S.sec(2)));
      const pa = pullAnalysis(S, p, C, prefix, name, isSnatch, m.finish);
      if (isSnatch) {
        const out = S.footOut[C];
        pa.checks.push(
          pressOutCheck(S, 'catch-lock', 'Locked out in the catch, no press-out', C, Math.min(St, C + S.sec(0.6))),
          check({
            id: 'catch-feet', label: 'Bar over the feet in the catch', value: out, display: cm(out),
            status: grade(out, (v) => v <= 0.01, (v) => v <= 0.05), at: C,
            ok: 'Bar balanced over the feet', bad: 'Bar outside your base in the catch: you will chase it',
            why: 'In the overhead squat the bar must stay over the feet. The head moves forward and the torso inclines slightly to keep it there.',
            limit: 'Pass: bar between heel and toe, warn ≤ 5 cm outside', basis: 'estimate', sources: ['everettSnatchOH'],
          }),
          recoveryCheck(S, 'recover', 'Stable recovery', C, St),
          neckCheck(S, 'neck', 'Bar over the back of the neck', St, Math.max(St + 1, low ? low.lowerStart : end)),
          ...(low ? stillCheck(S, 'still', St, low.lowerStart) : []),
        );
        pa.metrics.push({ id: 'recovery', label: 'Recovery time', value: S.t[St] - S.t[C], display: secs(S.t[St] - S.t[C]), at: St });
      } else {
        pa.checks.push(...cleanChecks(S, C));
        pa.metrics.push({ id: 'clean-stand', label: 'Clean recovery time', value: S.t[St] - S.t[C], display: secs(S.t[St] - S.t[C]), at: St });
      }
      pa.metrics.push(liftTime(S, p.L, St, !!p.hang));
      const marks: Record<string, number> = isSnatch ? { ...pm.marks, turnover: p.E, recover: C } : { ...pm.marks, catch: p.E, stand: C };
      if (low) marks.lower = low.lowerStart;
      return { start: pm.start, end, marks, peakSpeed: pa.peakSpeed, peakAt: C, metrics: pa.metrics, checks: pa.checks, warnings };
    },
  };
}

function cleanChecks(S: Signals, C: number): Check[] {
  const elbowsUp = S.upperArm[C];
  const torsoC = S.torso[C];
  return [
    check({
      id: 'clean-elbows', label: 'Clean: elbows up in the catch', value: elbowsUp, display: deg(elbowsUp),
      status: grade(elbowsUp, (v) => v >= 60, (v) => v >= 45), at: C,
      ok: 'Fast elbows, solid rack', bad: 'Elbows low in the catch: whip them through and up',
      why: 'High elbows give the bar a shelf on the shoulders and keep the torso upright. Low elbows let the bar roll forward and can make the elbows touch the knees.',
      limit: 'Pass: upper arm ≥ 60° from hanging (90° = parallel to floor), warn ≥ 45°', basis: 'estimate', sources: ['everettClean'],
    }),
    check({
      id: 'clean-torso', label: 'Clean: upright torso in the catch', value: torsoC, display: deg(torsoC),
      status: grade(torsoC, (v) => v <= 25, (v) => v <= 35), at: C,
      ok: 'Upright front squat', bad: 'Chest dropping in the catch: elbows up, chest up',
      why: 'The torso must be as upright as possible in the clean catch so the bar stays on the shoulders over the feet.',
      limit: 'Pass ≤ 25° forward lean, warn ≤ 35°', basis: 'estimate', sources: ['everettClean'],
    }),
  ];
}

/** Dip from the rack: torso, depth and a straight-down bar. Shared by the jerk and the dip on its own. */
function dipChecks(S: Signals, prefix: string, name: string, dipStart: number, dipBottom: number, standH: number) {
  const { win } = S;
  const dip = Math.max(0, standH - S.hipH[dipBottom]);
  const dipPct = (100 * dip) / S.heightM;
  const dipTorso = max(win(S.torso, dipStart, dipBottom).map(Math.abs));
  const dipShift = Math.abs(S.barX[dipBottom] - S.barX[dipStart]);
  const checks: Check[] = [
    check({
      id: `${prefix}torso`, label: `${name}: torso vertical in the dip`, value: dipTorso, display: deg(dipTorso),
      status: grade(dipTorso, (v) => v <= 8, (v) => v <= 15), at: dipBottom, frame: worst(S.torso, dipStart, dipBottom, Math.abs),
      ok: 'Vertical dip', bad: 'Torso tips forward in the dip: knees out, chest tall',
      why: 'A vertical torso lets the legs drive the bar straight up. Tipping forward sends the bar forward, so you have to chase it.',
      limit: 'Pass ≤ 8°, warn ≤ 15°', basis: 'estimate', sources: ['catalystDip'],
    }),
    check({
      id: `${prefix}depth`, label: `${name}: dip depth`, value: dipPct, display: `${(dip * 100).toFixed(0)} cm · ${dipPct.toFixed(0)}%`,
      status: grade(dipPct, (v) => v >= 8 && v <= 12, (v) => v >= 6 && v <= 14), at: dipBottom,
      ok: 'Dip depth in range', bad: dipPct < 8 ? 'Dip a bit deeper for more drive' : 'Dip too deep: harder to stay balanced and reverse fast',
      why: 'The basic guideline for jerk dip depth is about 10% of your height, adjusted a bit for jerk style. Too deep and you struggle to keep position and stop quickly at the bottom.',
      limit: 'Pass 8–12% of height, warn 6–14%', basis: 'coaching', sources: ['catalystDip'],
    }),
    check({
      id: `${prefix}straight`, label: `${name}: bar dips straight down`, value: dipShift, display: cm(dipShift),
      status: grade(dipShift, (v) => v <= 0.03, (v) => v <= 0.06), at: dipBottom,
      ok: 'Straight dip', bad: 'Bar shifts in the dip: stay balanced over the whole foot',
      why: 'Any forward or backward shift in the dip becomes a forward or backward drive.',
      limit: 'Pass ≤ 3 cm horizontal shift, warn ≤ 6 cm', basis: 'estimate', sources: [],
    }),
  ];
  return { checks, dip, dipPct };
}

/** Bar overhead for a moment: above the nose by `OVERHEAD` m. */
const OVERHEAD = 0.15;

/** Jerk from the rack: dip, drive, receive, recover, lower. The dip may start at `from` at the earliest. */
function findJerk(S: Signals, m: Extract<Move, { type: 'jerk' }>, from: number): Found | null {
  const { hipH, sec, win, t } = S;
  // A jerk starts from the rack: after a previous jerk, wait until the bar has come back down.
  let k0 = Math.max(0, from);
  while (k0 < S.n && S.barNose[k0] > 0) k0++;
  let a = -1;
  for (let k = k0; k < S.n; k++) {
    if (S.barNose[k] <= OVERHEAD) continue;
    let j = k;
    while (j < S.n - 1 && S.barNose[j + 1] > OVERHEAD) j++;
    if (j - k >= sec(0.15)) { a = k; break; }
    k = j;
  }
  if (a < 0) return null;
  let e = a;
  while (e < S.n - 1 && e - a < sec(8) && S.barNose[e + 1] > 0) e++;
  const winStart = Math.max(from, a - sec(1.5));
  const dipBottom = argmin(hipH, winStart, a);
  const standH = max(win(hipH, Math.max(from, dipBottom - sec(1.5)), dipBottom));
  let dipStart = dipBottom;
  while (dipStart > winStart && hipH[dipStart - 1] < standH - 0.01) dipStart--;
  const D = argmax(hipH, dipBottom, Math.min(e, dipBottom + sec(0.6)));
  const R = settleMin(hipH, D, Math.min(S.n - 1, D + sec(1)), 0.05);
  const St2 = standUp(S, R, Math.min(S.n - 1, R + sec(5)), standH);

  const warnings: string[] = [];
  const gap = median(win(S.feetGap, R, R + sec(0.2)));
  const split = gap >= 0.25 * S.heightM;
  if (m.style === 'split' && !split) warnings.push('Entered a split jerk, but the feet stayed side by side: this looks like a push or power jerk.');
  if (m.style === 'push' && split) warnings.push('Entered a push / power jerk, but the feet split front and back: this looks like a split jerk.');

  return {
    start: dipStart, ready: St2,
    build: (limit, lower) => {
      const low = lower ? lowering(S, St2, limit) : null;
      const end = Math.max(St2 + 1, low ? low.end : Math.min(limit, St2 + sec(2)));
      const dc = dipChecks(S, 'jerk-', 'Jerk', dipStart, dipBottom, standH);
      const driveKnee = max(win(S.knee, dipBottom, D));
      const jerkPeak = max(win(S.speed, dipBottom, R));
      const checks: Check[] = [
        ...dc.checks,
        check({
          id: 'jerk-drive', label: 'Jerk: full leg drive', value: driveKnee, display: deg(driveKnee),
          status: grade(driveKnee, (v) => v >= 165, (v) => v >= 155), at: D, frame: worst(S.knee, dipBottom, D),
          ok: 'Full leg drive', bad: 'Finish the drive before moving the feet',
          why: 'Moving the feet before the legs extend cuts off the drive and leaves you pressing the bar.',
          limit: 'Pass ≥ 165° knee, warn ≥ 155°', basis: 'estimate', sources: [],
        }),
        pressOutCheck(S, 'jerk-lock', 'Jerk: locked out on landing, no press-out', R, Math.min(St2, R + sec(0.6))),
        neckCheck(S, 'jerk-neck', 'Jerk: bar over the back of the neck', R, St2),
        recoveryCheck(S, 'jerk-recover', 'Jerk: stable recovery', R, St2),
        ...(low ? stillCheck(S, 'jerk-still', St2, low.lowerStart) : []),
      ];
      const metrics: Metric[] = [
        { id: 'jerk-dip', label: 'Jerk dip depth', value: dc.dip, display: `${cm(dc.dip)} · ${dc.dipPct.toFixed(0)}%`, at: dipBottom, ref: '≈ 10% of height', refSource: 'catalystDip' },
        { id: 'jerk-peak', label: 'Jerk peak speed', value: jerkPeak, display: ms(jerkPeak), at: R, frame: worst(S.speed, dipBottom, R) },
        { id: 'jerk-under', label: 'Jerk drop under time', value: t[R] - t[D], display: secs(t[R] - t[D]), at: R },
        { id: 'jerk-feet', label: 'Feet apart in the receive', value: gap, display: cm(gap), at: R, ref: `split if ≥ ${(25 * S.heightM).toFixed(0)} cm (25% of height)` },
      ];
      const marks: Record<string, number> = { dip: dipStart, drive: dipBottom, receive: D, recover: R };
      if (low) marks.lower = low.lowerStart;
      return { start: dipStart, end, marks, peakSpeed: jerkPeak, peakAt: R, metrics, checks, warnings };
    },
  };
}

/** A dip with the bar in the rack: the hips drop at least 6% of height and come back up, without going under. */
function findDip(S: Signals, from: number): Found | null {
  const { hipH, sec, win, t } = S;
  const need = 0.06 * S.heightM;
  for (let f = Math.max(0, from); f < S.n; f++) {
    const ref = max(win(hipH, Math.max(from, f - sec(2)), f));
    if (hipH[f] >= ref - need) continue;
    const bottom = settleMin(hipH, f, Math.min(S.n - 1, f + sec(1)), 0.03);
    let dipStart = bottom;
    while (dipStart > Math.max(0, from) && hipH[dipStart - 1] < ref - 0.01) dipStart--;
    let up = bottom + 1;
    while (up < S.n - 1 && up - bottom < sec(3) && hipH[up] < ref - 0.03) up++;
    const warnings: string[] = [];
    if (max(win(S.barNose, bottom, Math.min(S.n - 1, up + sec(0.3)))) > OVERHEAD) {
      warnings.push('The bar went overhead: this looks like a jerk, not a dip.');
    }
    return {
      start: dipStart, ready: up,
      build: (limit, lower) => {
        const low = lower ? lowering(S, up, limit) : null;
        const end = Math.max(up + 1, low ? low.end : Math.min(limit, up + sec(1.5)));
        const dc = dipChecks(S, 'dip-', 'Dip', dipStart, bottom, ref);
        const peak = max(win(S.speed, bottom, up));
        const metrics: Metric[] = [
          { id: 'dip-depth', label: 'Dip depth', value: dc.dip, display: `${cm(dc.dip)} · ${dc.dipPct.toFixed(0)}%`, at: bottom, ref: '≈ 10% of height', refSource: 'catalystDip' },
          { id: 'dip-down', label: 'Dip time', value: t[bottom] - t[dipStart], display: secs(t[bottom] - t[dipStart]), at: bottom },
          { id: 'dip-up', label: 'Back to standing', value: t[up] - t[bottom], display: secs(t[up] - t[bottom]), at: up },
        ];
        const marks: Record<string, number> = { dip: dipStart, up: bottom };
        if (low) marks.lower = low.lowerStart;
        return { start: dipStart, end, marks, peakSpeed: peak, peakAt: up, metrics, checks: dc.checks, warnings };
      },
    };
  }
  return null;
}

/** A squat (front or overhead): the hips drop near or below knee height and come back up. */
function findSquat(S: Signals, m: Extract<Move, { type: 'front-squat' | 'overhead-squat' }>, from: number): Found | null {
  const { hipH, kneeH, sec, win, t } = S;
  let f = Math.max(0, from);
  while (f < S.n && hipH[f] >= kneeH[f] + 0.15) f++;
  if (f >= S.n) return null;
  const bottom = settleMin(hipH, f, Math.min(S.n - 1, f + sec(3)), 0.05);
  const stand = max(win(hipH, Math.max(from, f - sec(3)), f));
  let down = f;
  while (down > Math.max(0, from) && hipH[down - 1] < stand - 0.03) down--;
  const up = standUp(S, bottom, Math.min(S.n - 1, bottom + sec(5)), stand);
  const front = m.type === 'front-squat';
  const name = front ? 'Front squat' : 'Overhead squat';
  const prefix = front ? 'fs-' : 'ohs-';
  return {
    start: down, ready: up,
    build: (limit, lower) => {
      const low = lower ? lowering(S, up, limit) : null;
      const end = Math.max(up + 1, low ? low.end : Math.min(limit, up + sec(1.5)));
      const depth = hipH[bottom] - kneeH[bottom];
      const checks: Check[] = [
        check({
          id: `${prefix}depth`, label: `${name}: hips below the knees`, value: depth, display: scm(depth),
          status: grade(depth, (v) => v <= 0, (v) => v <= POWER_HIP_OVER_KNEE), at: bottom,
          ok: 'Full depth', bad: 'Squat deeper: hips below the knees',
          why: 'The squat in the clean and the snatch catch is a full squat. Training it to full depth builds the position you receive the bar in.',
          limit: 'Pass: hip joint at or below the knee joint, warn up to 6 cm above (about parallel)', basis: 'estimate', sources: [],
        }),
      ];
      if (front) {
        checks.push(...cleanChecks(S, bottom).map((c) => ({ ...c, id: c.id.replace('clean-', 'fs-'), label: c.label.replace('Clean: ', 'Front squat: ').replace('in the catch', 'at the bottom') })));
      } else {
        const out = S.footOut[bottom];
        const lock = min(win(S.elbow, down, up));
        checks.push(
          check({
            id: 'ohs-feet', label: 'Overhead squat: bar over the feet', value: out, display: cm(out),
            status: grade(out, (v) => v <= 0.01, (v) => v <= 0.05), at: bottom,
            ok: 'Bar balanced over the feet', bad: 'Bar outside your base at the bottom: head through, chest up',
            why: 'In the overhead squat the bar must stay over the feet. The head moves forward and the torso inclines slightly to keep it there.',
            limit: 'Pass: bar between heel and toe, warn ≤ 5 cm outside', basis: 'estimate', sources: ['everettSnatchOH'],
          }),
          check({
            id: 'ohs-lock', label: 'Overhead squat: elbows locked', value: lock, display: deg(lock),
            status: grade(lock, (v) => v >= 165, (v) => v >= 155), at: up, frame: worst(S.elbow, down, up, (v) => -v),
            ok: 'Arms locked all the way', bad: 'Elbows bend in the squat: push up into the bar',
            why: 'Locked elbows put the bar on the skeleton instead of the triceps. Bending them in the hole is how snatches are lost.',
            limit: 'Pass ≥ 165° throughout, warn ≥ 155°', basis: 'estimate', sources: [],
          }),
          neckCheck(S, 'ohs-neck', 'Overhead squat: bar over the back of the neck', down, up),
        );
      }
      checks.push(recoveryCheck(S, `${prefix}recover`, `${name}: stable recovery`, bottom, up));
      const peak = max(win(S.speed, bottom, up));
      const metrics: Metric[] = [
        { id: `${prefix}knee`, label: 'Bottom knee angle', value: S.knee[bottom], display: deg(S.knee[bottom]), at: bottom },
        { id: `${prefix}hip-knee`, label: 'Bottom: hip vs knee', value: depth, display: scm(depth), at: bottom },
        { id: `${prefix}down`, label: 'Time down', value: t[bottom] - t[down], display: secs(t[bottom] - t[down]), at: bottom },
        { id: `${prefix}up`, label: 'Time up', value: t[up] - t[bottom], display: secs(t[up] - t[bottom]), at: up },
      ];
      const marks: Record<string, number> = { down, up: bottom };
      if (low) marks.lower = low.lowerStart;
      return { start: down, end, marks, peakSpeed: peak, peakAt: up, metrics, checks };
    },
  };
}

type CompDraft = Draft & { group: number; slot: number; move: Move };

/** Walks through the clip finding each entered movement in order. */
function detectComposition(S: Signals, comp: Composition): { drafts: CompDraft[]; warnings: string[] } {
  const warnings: string[] = [];
  const found: { g: number; s: number; m: Move; f: Found }[] = [];
  let cursor = 0;
  for (let g = 0; g < comp.repeats; g++) {
    comp.moves.forEach((m, s) => {
      const f = m.type === 'lift' ? findLift(S, m, cursor)
        : m.type === 'jerk' ? findJerk(S, m, cursor)
          : m.type === 'dip' ? findDip(S, cursor)
            : findSquat(S, m, cursor);
      if (!f) {
        const where = [comp.moves.length > 1 ? `movement ${s + 1}` : '', comp.repeats > 1 ? `repeat ${g + 1}` : ''].filter(Boolean).join(', ');
        warnings.push(`Couldn’t find the ${moveTitle(m).toLowerCase()}${where ? ` (${where})` : ''} in the video.`);
        return;
      }
      found.push({ g, s, m, f });
      cursor = f.ready + 1;
    });
  }
  const drafts = found.map((x, k) => {
    const next = found[k + 1];
    const limit = next ? next.f.start - 1 : S.n - 1;
    // No lowering when the bar stays where the next movement needs it (in the rack, or overhead).
    const keep = next && ((needsRack(next.m) && endsInRack(x.m)) || (next.m.type === 'overhead-squat' && endsOverhead(x.m)));
    return { ...x.f.build(Math.max(limit, x.f.ready), !keep), title: moveTitle(x.m), group: x.g, slot: x.s, move: x.m };
  });
  return { drafts, warnings };
}

// ---------- main ----------
/** Give either a composition (Olympic lifts) or a press. */
export interface AnalyzeOptions {
  heightCm: number;
  composition?: Composition;
  press?: PressId;
}

/** "Hang snatch pull, from above the knee → Snatch · ×2" */
export function compositionTitle(c: Composition): string {
  return c.moves.map(moveTitle).join(' → ') + (c.repeats > 1 ? ` · ×${c.repeats}` : '');
}

export function analyze(track: PoseTrack, opts: AnalyzeOptions): Analysis {
  const { frames, fps } = track;
  const n = frames.length;
  const valid = frames.map((f) => f.lm != null);
  if (valid.filter(Boolean).length < Math.min(10, n)) {
    throw new Error('No person detected in enough frames. Use a side view with the whole body visible.');
  }

  // Pick the side of the body that faces the camera (higher visibility).
  let visL = 0, visR = 0;
  for (const f of frames) {
    if (!f.lm) continue;
    for (const j of JOINTS) {
      visL += f.lm[CHAIN.L[j]].v;
      visR += f.lm[CHAIN.R[j]].v;
    }
  }
  const side: 'L' | 'R' = visL >= visR ? 'L' : 'R';
  const ids = CHAIN[side];

  const posSigma = Math.max(0.8, fps * 0.04);
  const good = plausibleFrames(track, ids);
  const series = (index: number): Pt[] => {
    const xs = fillGaps(frames.map((f, i) => (good[i] && f.lm && f.lm[index].v > 0.1 ? f.lm[index].x : null)));
    const ys = fillGaps(frames.map((f, i) => (good[i] && f.lm && f.lm[index].v > 0.1 ? f.lm[index].y : null)));
    const sx = gaussSmooth(xs, posSigma), sy = gaussSmooth(ys, posSigma);
    return sx.map((x, i) => ({ x, y: sy[i] }));
  };
  const joints = {} as Record<Joint | 'nose', Pt[]>;
  for (const j of JOINTS) joints[j] = series(ids[j]);
  joints.nose = series(NOSE);
  const J = joints;

  const facing: 1 | -1 = median(J.toe.map((p, i) => p.x - J.heel[i].x)) >= 0 ? 1 : -1;
  const heightM = opts.heightCm / 100;

  // Phones are often handheld: the camera follows the lifter, tilts and zooms. So the floor line and the
  // scale are measured per frame instead of once for the whole clip.
  const sec = (s: number) => Math.max(1, Math.round(s * fps));
  // Floor: the lowest foot point over the last/next 0.5 s (a short jump in the pull doesn't lift it).
  const footY = J.heel.map((p, i) => Math.max(p.y, J.toe[i].y));
  const ground = gaussSmooth(rollMax(footY, sec(0.5)), Math.max(1, fps * 0.2));
  // Scale: torso + thigh + shin length in pixels. Each segment shows its true length when it is across the
  // camera's view, so take its longest recent length, then compare with body proportions
  // (shoulder–hip ≈ 0.288, hip–knee ≈ 0.245, knee–ankle ≈ 0.246 of height; Winter, Biomechanics of Human Movement).
  const seg = (a: Pt[], b: Pt[]) => rollMax(a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)), sec(1));
  const trunk = seg(J.sh, J.hip), thigh = seg(J.hip, J.kn), shin = seg(J.kn, J.an);
  const ppm = gaussSmooth(trunk.map((v, i) => Math.max(1, (v + thigh[i] + shin[i]) / (0.779 * heightM))), Math.max(1, fps * 0.3));
  const pxPerM = median(ppm);
  const groundY = median(ground);
  const footSigma = Math.max(1, fps * 0.25);
  const heelX = gaussSmooth(J.heel.map((p) => p.x), footSigma);
  const toeX = gaussSmooth(J.toe.map((p) => p.x), footSigma);
  const midfoot = heelX.map((h, i) => (h + toeX[i]) / 2);
  // The ball of the foot sits ~70% of the way from heel to toe (approximation).
  const ballX = heelX.map((h, i) => h + 0.7 * (toeX[i] - h));
  // Slow-moving reference on the platform for horizontal bar travel: cancels camera panning, but not
  // the quick foot movement of the catch.
  const baseX = gaussSmooth(midfoot, Math.max(1, fps * 0.75));

  // Bar ~ between wrist and knuckles.
  const bar = J.wr.map((w, i) => ({ x: w.x + 0.4 * (J.idx[i].x - w.x), y: w.y + 0.4 * (J.idx[i].y - w.y) }));
  const up = (y: number, i: number) => (ground[i] - y) / ppm[i]; // m above the floor
  const barH = bar.map((b, i) => (J.sh[i].y - b.y) / ppm[i]);
  const barFloor = bar.map((b, i) => up(b.y, i));
  const barUp = gaussSmooth(barFloor, Math.max(1, fps * 0.05));
  const speed = gaussSmooth(deriv(barUp, 1 / fps), Math.max(0.8, fps * 0.03));
  const fwd = (a: number, b: number, i: number) => ((a - b) * facing) / ppm[i];

  const S: Signals = {
    n, fps, t: frames.map((f) => f.t), heightM, facing, pxPerM,
    sec,
    win: (a, s, e) => {
      const s2 = Math.max(0, Math.min(a.length - 1, s));
      const e2 = Math.max(s2, Math.min(a.length - 1, e));
      return a.slice(s2, e2 + 1);
    },
    J, bar, barH, barUp, barFloor, speed,
    barX: bar.map((b, i) => fwd(b.x, baseX[i], i)),
    knee: J.kn.map((k, i) => angle3(J.hip[i], k, J.an[i])),
    kneeH: J.kn.map((k, i) => up(k.y, i)),
    hipAng: J.hip.map((h, i) => angle3(J.sh[i], h, J.kn[i])),
    hipH: J.hip.map((h, i) => up(h.y, i)),
    elbow: J.el.map((e, i) => angle3(J.sh[i], e, J.wr[i])),
    torso: J.hip.map((h, i) => fromVertical(h, J.sh[i], facing)),
    forearm: J.el.map((e, i) => Math.abs(fromVertical(e, J.wr[i], facing))),
    upperArm: J.sh.map((s, i) => 180 - Math.abs(fromVertical(s, J.el[i], facing))),
    armFromDown: J.sh.map((s, i) => 180 - Math.abs(fromVertical(s, bar[i], facing))),
    barFwd: bar.map((b, i) => fwd(b.x, midfoot[i], i)),
    barBall: bar.map((b, i) => fwd(b.x, ballX[i], i)),
    barShoulder: bar.map((b, i) => fwd(b.x, J.sh[i].x, i)),
    barNeck: bar.map((b, i) => fwd(b.x, J.ear[i].x, i)),
    footOut: bar.map((b, i) => {
      const lo = Math.min(heelX[i], toeX[i]), hi = Math.max(heelX[i], toeX[i]);
      return Math.max(0, lo - b.x, b.x - hi) / ppm[i];
    }),
    hipFwd: J.hip.map((h, i) => {
      const s = J.sh[i], a = J.an[i];
      const dy = a.y - s.y || 1;
      const lineX = s.x + ((a.x - s.x) * (h.y - s.y)) / dy;
      return ((h.x - lineX) * facing) / ppm[i];
    }),
    barNose: bar.map((b, i) => (J.nose[i].y - b.y) / ppm[i]),
    feetGap: (() => {
      // Both ankles: in a split the far leg is often half hidden, but its ankle is still placed well apart.
      const aL = series(CHAIN.L.an), aR = series(CHAIN.R.an);
      return aL.map((p, i) => Math.abs(p.x - aR[i].x) / ppm[i]);
    })(),
    standHip: 0,
    handVis: gaussSmooth(frames.map((f, i) => (good[i] && f.lm ? Math.max(f.lm[CHAIN.L.wr].v, f.lm[CHAIN.R.wr].v) : 0)), Math.max(1, fps * 0.1)),
  };
  S.standHip = percentile(S.hipH, 90);
  const handsPoor = percentile(S.handVis.filter((_, i) => valid[i]), 50) < HANDS_SEEN;

  if (!opts.composition === !opts.press) throw new Error('Give either a composition or a press.');
  let drafts: (Draft & Partial<Pick<Rep, 'group' | 'slot' | 'move'>>)[];
  let warnings: string[] = [];
  let title: string;
  if (opts.composition) {
    const errs = validateComposition(opts.composition);
    if (errs.length) throw new Error(errs.join(' '));
    ({ drafts, warnings } = detectComposition(S, opts.composition));
    if (handsPoor) {
      warnings.unshift('The pose model can hardly see the hands in this video, so the bar position is rough. Try another pose model (Full usually tracks the hands best).');
    }
    title = compositionTitle(opts.composition);
  } else {
    drafts = detectPress(S, opts.press === 'push-press');
    title = PRESSES[opts.press!].title;
  }

  const reps: Rep[] = drafts.map((d, index) => ({
    ...d,
    index,
    title: d.title ?? title,
    group: d.group ?? index,
    slot: d.slot ?? 0,
    warnings: d.warnings ?? [],
    phases: d.phases ?? phaseOrder(d.marks, opts.press ? PRESSES[opts.press].phases : undefined),
  }));
  // Compare speed only between reps of the same lift (a jerk's speed says nothing about a clean's).
  for (const r of reps) {
    const first = reps.find((x) => x.title === r.title);
    if (!first || first === r) continue;
    const v = (r.peakSpeed / first.peakSpeed - 1) * 100;
    r.metrics.push({ id: 'vs-rep1', label: `Peak speed vs rep ${first.index + 1}`, value: v, display: `${v > 0 ? '+' : ''}${v.toFixed(0)}%`, at: r.peakAt });
  }

  // ---------- phases ----------
  const phase: string[] = new Array(n).fill('');
  for (const r of reps) {
    const marks = r.phases.map((p) => [p, r.marks[p]] as const);
    marks.forEach(([p, s], k) => {
      const e = k + 1 < marks.length ? marks[k + 1][1] - 1 : r.end;
      for (let f = s; f <= e; f++) phase[f] = p;
    });
  }
  const repOf: number[] = new Array(n).fill(reps.length ? 0 : -1);
  for (let k = 0, ri = 0; k < n && reps.length; k++) {
    while (ri < reps.length - 1 && k >= reps[ri + 1].start - S.sec(0.3)) ri++;
    repOf[k] = ri;
  }

  const oly = !!opts.composition;
  return {
    kind: oly ? 'oly' : 'press', title, composition: opts.composition, warnings,
    fps, n, duration: track.duration, width: track.width, height: track.height,
    t: S.t, valid, side, facing, pxPerM, groundY, midfoot, joints, bar, barH, barFloor, speed,
    knee: S.knee, hipAng: S.hipAng, hipH: S.hipH, elbow: S.elbow, torso: S.torso, forearm: S.forearm,
    upperArm: S.upperArm, barFwd: S.barFwd, hipFwd: S.hipFwd,
    chartLabel: oly ? 'Bar height from floor' : 'Bar height vs shoulder',
    chartVals: oly ? barFloor : barH,
    phase, repOf, reps,
  };
}

/** Phases in the order they happened. Two phases on the same frame keep only the later one. */
function phaseOrder(marks: Record<string, number>, order?: string[]): string[] {
  const names = order ? order.filter((p) => marks[p] != null) : Object.keys(marks);
  const sorted = names.slice().sort((a, b) => marks[a] - marks[b]);
  return sorted.filter((p, k) => k + 1 >= sorted.length || marks[sorted[k + 1]] > marks[p]);
}

const W: Record<Status, number> = { pass: 1, warn: 0.5, fail: 0 };

/** Score from the checks known at frame `i` (all checks if i is omitted). null if none known yet. */
export function repScore(r: Rep, i = Infinity): number | null {
  const known = r.checks.filter((c) => c.at <= i);
  if (!known.length) return null;
  return Math.round((100 * known.reduce((s, c) => s + W[c.status], 0)) / known.length);
}
