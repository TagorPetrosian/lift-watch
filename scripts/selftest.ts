// Synthetic lifts generated with a small 2D body model (leg + arm IK driven by keyframes),
// used to sanity-check movement detection, phases, metrics, checks and warnings for every movement.
// Run: npm test
import { readFileSync } from 'node:fs';
import * as P from '../src/profiles.ts';
import { analyze, repScore, validateComposition, type PressId, type Move, type LiftStart, type Finish } from '../src/analysis.ts';

type V = { x: number; h: number }; // metres: x forward (lifter faces +x), h above floor
type BarK = { abs: [h: number, x: number] } | { sh: [dy: number, dx: number] };
type KF = [t: number, hip: number, torsoDeg: number, bar: BarK, hipX?: number];

const RACK: BarK = { sh: [0.03, 0.06] }; // clean/jerk rack: bar on the shoulders, elbows high
const PRESS_RACK: BarK = { sh: [0.02, 0.04] }; // press rack: forearms under the bar
const OH: BarK = { sh: [0.62, 0] };
const SHIN = 0.45, THIGH = 0.45, TORSO = 0.52, UPPER = 0.3, FORE = 0.32;
const PPM = 500, OX = 300, GY = 1150; // pixels
const HEIGHT_CM = 178;

const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;

function ik(a: V, b: V, l1: number, l2: number, pick: (p: V, q: V) => V): V {
  const dx = b.x - a.x, dh = b.h - a.h;
  const d = Math.min(Math.hypot(dx, dh), l1 + l2 - 1e-6);
  if (Math.hypot(dx, dh) >= l1 + l2 - 1e-6) return { x: a.x + (dx * l1) / (l1 + l2), h: a.h + (dh * l1) / (l1 + l2) };
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const off = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  const ux = dx / d, uh = dh / d;
  const p = { x: a.x + ux * along, h: a.h + uh * along };
  return pick({ x: p.x - uh * off, h: p.h + ux * off }, { x: p.x + uh * off, h: p.h - ux * off });
}

// Hips go back only below a quarter squat, unless a keyframe sets the hip position explicitly.
const defaultHipX = (hip: number) => -0.05 - 0.45 * Math.max(0, 0.9 - hip);

function body(hip: number, torsoDeg: number, hipX: number) {
  const an = { x: -0.05, h: 0.08 + Math.max(0, hip - 0.98) }; // up on the toes at full extension
  const hp = { x: hipX, h: hip };
  const kn = ik(an, hp, SHIN, THIGH, (p, q) => (p.x > q.x ? p : q)); // knees forward
  const th = (torsoDeg * Math.PI) / 180;
  const sh = { x: hp.x + TORSO * Math.sin(th), h: hp.h + TORSO * Math.cos(th) };
  return { an, hp, kn, sh };
}

function simulate(kfs: KF[], reps: number, repLen: number, pressRack = false, lead = 0.4, fps = 30) {
  const duration = lead + reps * repLen + 0.4;
  const frames = [];
  for (let i = 0; i < Math.floor(duration * fps); i++) {
    const t = i / fps;
    const local = Math.min(Math.max(0, t - lead - Math.floor((t - lead) / repLen) * repLen), repLen);
    const rep = Math.floor((t - lead) / repLen);
    const u0 = t < lead || rep >= reps ? 0 : local;
    let k = 0;
    while (k < kfs.length - 2 && kfs[k + 1][0] <= u0) k++;
    const [t0, h0, a0, b0] = kfs[k], [t1, h1, a1, b1] = kfs[k + 1];
    const u = smooth((u0 - t0) / (t1 - t0));
    const x0 = kfs[k][4] ?? defaultHipX(h0), x1 = kfs[k + 1][4] ?? defaultHipX(h1);
    const B = body(lerp(h0, h1, u), lerp(a0, a1, u), lerp(x0, x1, u));
    const res = (b: BarK): V => ('abs' in b ? { h: b.abs[0], x: b.abs[1] } : { h: B.sh.h + b.sh[0], x: B.sh.x + b.sh[1] });
    const p0 = res(b0), p1 = res(b1);
    const bar = { x: lerp(p0.x, p1.x, u), h: lerp(p0.h, p1.h, u) };
    const nearSh = !pressRack && Math.hypot(bar.x - B.sh.x, bar.h - B.sh.h) < 0.25;
    // In the front rack the bar sits in the fingers with the wrist bent back: shorter effective forearm, elbows forward.
    const el = ik(B.sh, bar, UPPER, nearSh ? 0.25 : FORE, (p, q) => (nearSh ? (p.x > q.x ? p : q) : p.h < q.h ? p : q));
    const px = (v: V) => ({ x: OX + v.x * PPM, y: GY - v.h * PPM });
    const ear = { x: B.sh.x + 0.02, h: B.sh.h + 0.06 }, nose = { x: B.sh.x + 0.08, h: B.sh.h + 0.07 };
    const lm = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, v: 0.05 }));
    const put = (idx: number, v: V) => (lm[idx] = { ...px(v), z: 0, v: 0.99 });
    put(0, nose); put(7, ear); put(11, B.sh); put(13, el); put(15, bar); put(19, bar);
    put(23, B.hp); put(25, B.kn); put(27, B.an); put(29, { x: -0.15, h: 0 }); put(31, { x: 0.09, h: 0 });
    for (const [a, b] of [[8, 7], [12, 11], [14, 13], [16, 15], [20, 19], [24, 23], [26, 25], [28, 27], [30, 29], [32, 31]]) lm[a] = { ...lm[b], v: 0.4 };
    frames.push({ t, lm });
  }
  return { fps, width: 800, height: 1300, duration, frames };
}

// ---------- keyframe pieces ----------
const SETUP = (t: number): KF => [t, 0.54, 55, { abs: [0.22, 0.018] }, -0.39];
const OFF_FLOOR = (t: number): KF => [t, 0.8, 50, { abs: [0.56, -0.02] }, -0.37];

const L = (lift: 'snatch' | 'clean', start: LiftStart, finish: Finish): Move => ({ type: 'lift', lift, start, finish });
const SNATCH = L('snatch', 'floor', 'squat');
const PUSH_JERK: Move = { type: 'jerk', style: 'push' };

interface Scenario {
  name: string;
  /** A press, or the composition done in each cycle of the keyframes. */
  what: PressId | Move[];
  reps: number; // cycles of the keyframes
  repLen: number;
  kfs: KF[];
  /** Seconds into a cycle where the first movement starts. */
  liftoff: number;
  pressRack?: boolean;
  titles?: string[]; // per movement in a cycle
  phases?: string[][]; // per movement in a cycle
  minScore?: number;
}

const SCENARIOS: Scenario[] = [
  {
    name: 'push press', what: 'push-press', reps: 3, repLen: 3.2, liftoff: 0.3, pressRack: true,
    kfs: [[0, 0.98, 0, PRESS_RACK], [0.3, 0.98, 0, PRESS_RACK], [0.6, 0.9, 0, PRESS_RACK, -0.05], [0.75, 0.98, 0, { sh: [0.1, 0.03] }],
      [1.5, 0.98, 0, OH], [1.8, 0.98, 0, OH], [2.6, 0.98, 0, PRESS_RACK], [3.2, 0.98, 0, PRESS_RACK]],
  },
  {
    name: 'snatch', what: [SNATCH], reps: 2, repLen: 5.5, liftoff: 0.5, titles: ['Snatch'],
    phases: [['pull 1', 'pull 2', 'turnover', 'recover', 'lower']],
    kfs: [SETUP(0), SETUP(0.5), OFF_FLOOR(1.0),
      [1.3, 1.02, -5, { abs: [0.95, 0] }], [1.5, 0.8, 5, { abs: [1.3, 0.02] }], [1.8, 0.45, 15, { sh: [0.6, 0.085] }],
      [2.2, 0.45, 15, { sh: [0.6, 0.085] }], [3.0, 0.98, 0, OH], [4.0, 0.98, 0, OH], [4.6, 0.98, 10, { abs: [0.9, 0.05] }],
      [5.5, 0.98, 10, { abs: [0.9, 0.05] }]],
  },
  {
    name: 'clean → push jerk', what: [L('clean', 'floor', 'squat'), PUSH_JERK], reps: 2, repLen: 8.5, liftoff: 0.5,
    titles: ['Clean', 'Push / power jerk'],
    phases: [['pull 1', 'pull 2', 'catch', 'stand'], ['dip', 'drive', 'receive', 'recover', 'lower']],
    kfs: [SETUP(0), SETUP(0.5), OFF_FLOOR(1.0),
      [1.3, 1.02, -5, { abs: [0.85, 0] }], [1.5, 0.8, 10, { abs: [1.25, 0.03] }], [1.75, 0.45, 20, RACK], [2.0, 0.45, 20, RACK],
      [2.8, 0.98, 0, RACK], [3.8, 0.98, 0, RACK], [4.1, 0.81, 0, RACK, -0.05], [4.3, 1.02, 0, { sh: [0.2, 0.05] }],
      [4.55, 0.8, 0, OH], [5.4, 0.98, 0, OH], [6.4, 0.98, 0, OH], [7.0, 0.98, 10, { abs: [0.9, 0.05] }], [8.5, 0.98, 10, { abs: [0.9, 0.05] }]],
  },
  {
    // Stand with the bar, lower it to mid-thigh, pause, then snatch and catch above parallel.
    name: 'hang power snatch', what: [L('snatch', 'above-knee', 'power')], reps: 2, repLen: 5.5, liftoff: 0.5,
    titles: ['Hang power snatch, from above the knee'], phases: [['hang', 'pull 2', 'turnover', 'recover', 'lower']],
    kfs: [[0, 0.98, 0, { abs: [0.86, 0.03] }], [0.5, 0.98, 0, { abs: [0.86, 0.03] }], [1.1, 0.86, 30, { abs: [0.66, 0.04] }, -0.13],
      [1.4, 0.86, 30, { abs: [0.66, 0.04] }, -0.13], [1.65, 1.02, -5, { abs: [0.95, 0] }], [1.85, 0.85, 5, { abs: [1.3, 0.02] }],
      [2.1, 0.76, 8, OH], [2.4, 0.76, 8, OH], [3.0, 0.98, 0, OH], [4.0, 0.98, 0, OH],
      [4.6, 0.98, 10, { abs: [0.86, 0.03] }], [5.5, 0.98, 0, { abs: [0.86, 0.03] }]],
  },
  {
    // Power clean from the floor, stand, then lower the bar to the hips.
    name: 'power clean', what: [L('clean', 'floor', 'power')], reps: 2, repLen: 6, liftoff: 0.5, titles: ['Power clean'],
    phases: [['pull 1', 'pull 2', 'catch', 'stand', 'lower']],
    kfs: [SETUP(0), SETUP(0.5), OFF_FLOOR(1.0),
      [1.3, 1.02, -5, { abs: [0.85, 0] }], [1.5, 0.85, 8, { abs: [1.25, 0.03] }], [1.7, 0.75, 15, RACK], [1.9, 0.75, 15, RACK],
      [2.5, 0.98, 0, RACK], [3.8, 0.98, 0, RACK], [4.4, 0.98, 0, { abs: [0.88, 0.05] }], [6.0, 0.98, 0, { abs: [0.88, 0.05] }]],
  },
  {
    // Clip starts with the bar already racked: jerk only.
    name: 'push jerk', what: [PUSH_JERK], reps: 2, repLen: 5, liftoff: 0.8, titles: ['Push / power jerk'],
    phases: [['dip', 'drive', 'receive', 'recover', 'lower']],
    kfs: [[0, 0.98, 0, RACK], [0.8, 0.98, 0, RACK], [1.1, 0.81, 0, RACK, -0.05], [1.3, 1.02, 0, { sh: [0.2, 0.05] }],
      [1.55, 0.8, 0, OH], [2.4, 0.98, 0, OH], [3.4, 0.98, 0, OH], [4.2, 0.98, 0, RACK], [5.0, 0.98, 0, RACK]],
  },
  {
    // Pull from the floor to full extension with a shrug, then back down: no catch.
    name: 'snatch pull', what: [L('snatch', 'floor', 'pull')], reps: 2, repLen: 3.5, liftoff: 0.5, titles: ['Snatch pull'],
    phases: [['pull 1', 'pull 2', 'lower']],
    kfs: [SETUP(0), SETUP(0.5), OFF_FLOOR(1.0), [1.3, 1.02, -5, { abs: [0.95, 0] }], [1.45, 1.02, -5, { abs: [1.1, 0] }],
      [1.75, 0.98, 0, { abs: [0.9, 0.03] }],
      SETUP(2.6), SETUP(3.5)],
  },
  {
    // Snatch pull, back to the floor, then a snatch: one composition, twice.
    name: 'snatch pull → snatch', what: [L('snatch', 'floor', 'pull'), SNATCH], reps: 2, repLen: 8.2, liftoff: 0.5,
    titles: ['Snatch pull', 'Snatch'],
    kfs: [SETUP(0), SETUP(0.5), OFF_FLOOR(1.0), [1.3, 1.02, -5, { abs: [0.95, 0] }], [1.45, 1.02, -5, { abs: [1.1, 0] }],
      [1.75, 0.98, 0, { abs: [0.9, 0.03] }],
      SETUP(2.6), SETUP(3.2), OFF_FLOOR(3.7), [4.0, 1.02, -5, { abs: [0.95, 0] }], [4.2, 0.8, 5, { abs: [1.3, 0.02] }],
      [4.5, 0.45, 15, { sh: [0.6, 0.085] }], [4.9, 0.45, 15, { sh: [0.6, 0.085] }], [5.7, 0.98, 0, OH], [6.7, 0.98, 0, OH],
      [7.3, 0.98, 10, { abs: [0.9, 0.05] }], [8.2, 0.98, 10, { abs: [0.9, 0.05] }]],
  },
  {
    name: 'front squat', what: [{ type: 'front-squat' }], reps: 2, repLen: 4, liftoff: 0.8, titles: ['Front squat'],
    phases: [['down', 'up']], minScore: 0,
    kfs: [[0, 0.98, 0, RACK], [0.8, 0.98, 0, RACK], [1.8, 0.42, 15, RACK], [2.2, 0.42, 15, RACK], [3.2, 0.98, 0, RACK], [4.0, 0.98, 0, RACK]],
  },
  {
    name: 'overhead squat', what: [{ type: 'overhead-squat' }], reps: 2, repLen: 4, liftoff: 0.8, titles: ['Overhead squat'],
    phases: [['down', 'up']], minScore: 0,
    kfs: [[0, 0.98, 0, OH], [0.8, 0.98, 0, OH], [1.8, 0.45, 10, OH], [2.2, 0.45, 10, OH], [3.2, 0.98, 0, OH], [4.0, 0.98, 0, OH]],
  },
  {
    // A dip on its own, stand, then the jerk with its own dip.
    name: 'dip → push jerk', what: [{ type: 'dip' }, PUSH_JERK], reps: 2, repLen: 6.5, liftoff: 0.8, titles: ['Dip', 'Push / power jerk'],
    phases: [['dip', 'up'], ['dip', 'drive', 'receive', 'recover', 'lower']],
    kfs: [[0, 0.98, 0, RACK], [0.8, 0.98, 0, RACK], [1.1, 0.81, 0, RACK, -0.05], [1.5, 0.98, 0, RACK], [2.3, 0.98, 0, RACK],
      [2.6, 0.81, 0, RACK, -0.05], [2.8, 1.02, 0, { sh: [0.2, 0.05] }], [3.05, 0.8, 0, OH], [3.9, 0.98, 0, OH], [4.9, 0.98, 0, OH],
      [5.7, 0.98, 0, RACK], [6.5, 0.98, 0, RACK]],
  },
];

let ok = true;
const expect = (cond: boolean, msg: string) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) ok = false;
};
const run = (sc: Scenario, what: PressId | Move[] = sc.what) =>
  analyze(simulate(sc.kfs, sc.reps, sc.repLen, sc.pressRack), {
    heightCm: HEIGHT_CM, ...(typeof what === 'string' ? { press: what } : { composition: { moves: what, repeats: sc.reps } }),
  });
const scenario = (name: string) => SCENARIOS.find((x) => x.name === name)!;

for (const sc of SCENARIOS) {
  const A = run(sc);
  const per = typeof sc.what === 'string' ? 1 : sc.what.length;
  console.log(`\n== ${sc.name}: side=${A.side} facing=${A.facing} pxPerM=${A.pxPerM.toFixed(0)} reps=${A.reps.length}`);
  expect(Math.abs(A.pxPerM - PPM) / PPM < 0.06, 'scale within 6%');
  expect(A.reps.length === sc.reps * per, `found ${sc.reps * per} movements`);
  expect(A.warnings.length === 0, `no clip warnings ${A.warnings.join(' | ')}`);
  for (const r of A.reps) {
    console.log(`  rep ${r.group + 1}.${r.slot + 1} ${r.title} | score ${repScore(r)} | ` + r.phases.map((p) => `${p} ${A.t[r.marks[p]].toFixed(2)}`).join(' · ') + ` · end ${A.t[r.end].toFixed(2)}`);
    console.log('    ' + r.metrics.map((m) => `${m.label}=${m.display}`).join(' | '));
    console.log('    ' + r.checks.map((c) => `${c.id}=${c.display}:${c.status}`).join('  '));
    const fr = r.phases.map((p) => r.marks[p]);
    expect(fr.every((f, k) => k === 0 || f > fr[k - 1]) && r.end > fr[fr.length - 1], 'phases strictly ordered');
    expect(r.warnings.length === 0, `no warnings ${r.warnings.join(' | ')}`);
    if (r.slot === 0) {
      const expectedStart = 0.4 + r.group * sc.repLen + sc.liftoff;
      expect(Math.abs(A.t[r.start] - expectedStart) < 0.2, `starts ≈ ${expectedStart.toFixed(2)} s (got ${A.t[r.start].toFixed(2)})`);
    }
    expect((repScore(r) ?? 0) >= (sc.minScore ?? 80), `clean synthetic rep scores ≥ ${sc.minScore ?? 80}`);
    const title = sc.titles?.[r.slot];
    if (title) expect(r.title === title, `title "${title}" (got "${r.title}")`);
    const phases = sc.phases?.[r.slot];
    if (phases) expect(r.phases.join() === phases.join(), `phases ${phases.join(' → ')} (got ${r.phases.join(' → ')})`);
  }
  if (sc.name === 'snatch') {
    for (const r of A.reps) expect(A.knee[r.marks.recover] < 100, 'snatch caught in a deep squat (knee < 100°)');
  }
  if (sc.name === 'clean → push jerk') {
    for (const r of A.reps.filter((x) => x.slot === 1)) {
      const dip = r.metrics.find((m) => m.id === 'jerk-dip')!.value;
      expect(Math.abs(dip - 0.17) < 0.03, `jerk dip ≈ 17 cm (got ${(dip * 100).toFixed(1)})`);
      expect(Math.abs(A.t[r.marks.dip] - (0.4 + r.group * sc.repLen + 3.8)) < 0.2, 'jerk dip starts ≈ 3.8 s into the cycle');
    }
  }
}

// Grading follows what was entered.
{
  const ids = (name: string) => run(scenario(name)).reps[0].checks.map((c) => c.id);
  console.log('\n== variant checks');
  const hang = ids('hang power snatch');
  expect(['hang', 'hang-balance', 'hang-arms', 'power-knees', 'power-torso'].every((id) => hang.includes(id)), 'hang power snatch gets hang and power checks');
  expect(!hang.includes('start') && !hang.includes('toward'), 'hang snatch skips floor-only checks');
  const squat = ids('snatch');
  expect(!squat.some((id) => id.startsWith('power-') || id.startsWith('hang')), 'squat snatch from the floor has no hang/power checks');
  expect(ids('power clean').includes('clean-power-knees'), 'power clean gets the power catch check');
  const pull = ids('snatch pull');
  expect(pull.includes('hang-arms') && pull.includes('ext'), 'pull gets the arms-long and extension checks');
  expect(!pull.some((id) => ['loop', 'catch-lock', 'catch-feet', 'neck'].includes(id)), 'pull has no catch checks');
}

// Warnings when the video doesn't look like the entry.
{
  console.log('\n== mismatch warnings');
  const warns = (name: string, what: Move[]) => run(scenario(name), what).reps.flatMap((r) => r.warnings);
  expect(warns('snatch', [L('snatch', 'floor', 'power')]).some((w) => /squat catch/.test(w)), 'power entered, squat seen');
  expect(warns('hang power snatch', [L('snatch', 'above-knee', 'squat')]).some((w) => /power catch/.test(w)), 'squat entered, power seen');
  expect(warns('hang power snatch', [L('snatch', 'floor', 'power')]).some((w) => /seems to start/.test(w)), 'floor entered, hang seen');
  expect(warns('snatch', [L('snatch', 'hip', 'squat')]).some((w) => /from the floor/.test(w)), 'hang entered, floor seen');
  expect(warns('push jerk', [{ type: 'jerk', style: 'split' }]).some((w) => /side by side/.test(w)), 'split entered, push seen');
}

// Compositions that can't be done.
{
  console.log('\n== validation');
  const v = (moves: Move[], repeats = 1) => validateComposition({ moves, repeats });
  expect(v([L('snatch', 'above-knee', 'pull'), L('snatch', 'above-knee', 'pull'), SNATCH]).length === 0, 'hang snatch pull, hang snatch pull, snatch is fine');
  expect(v([L('clean', 'floor', 'squat'), { type: 'dip' }, { type: 'jerk', style: 'split' }], 5).length === 0, 'clean, dip, split jerk ×5 is fine');
  expect(v([SNATCH, { type: 'overhead-squat' }]).length === 0, 'snatch then overhead squat is fine');
  expect(v([SNATCH, L('clean', 'floor', 'squat')]).some((e) => /same composition/.test(e)), 'snatch + clean is refused');
  expect(v([SNATCH, PUSH_JERK]).some((e) => /same composition/.test(e)), 'snatch + jerk is refused');
  expect(v([L('clean', 'floor', 'pull'), PUSH_JERK]).some((e) => /on the shoulders/.test(e)), 'jerk after a clean pull is refused');
  expect(v([L('snatch', 'floor', 'pull'), { type: 'overhead-squat' }]).some((e) => /overhead/.test(e)), 'overhead squat after a pull is refused');
  expect(v([SNATCH, SNATCH, SNATCH, SNATCH]).length > 0, 'more than 3 movements is refused');
  expect(v([SNATCH], 6).length > 0 && v([], 1).length > 0, 'repeats and empty compositions are checked');
}

// Real clips (local only: tests/ is git-ignored). Each file name says what was lifted.
// `*-heavy.json` are the same videos tracked with the Heavy pose model, which barely sees the hands there and
// once loses the lifter for a few frames mid-snatch: they must still give the right lifts, with one
// "hands" warning instead of wrong ones.
const REAL: Record<string, { moves: Move[]; repeats: number; titles: string[]; start?: number[]; handsPoor?: boolean }> = {
  'hang-snatch.json': { moves: [L('snatch', 'hip', 'squat')], repeats: 1, titles: ['Hang snatch, from the hip'] },
  'hang-snatch-heavy.json': { moves: [L('snatch', 'hip', 'squat')], repeats: 1, titles: ['Hang snatch, from the hip'], handsPoor: true },
  'snatch.json': { moves: [SNATCH], repeats: 2, titles: ['Snatch', 'Snatch'], start: [2.67, 8.13] },
  'snatch-heavy.json': { moves: [SNATCH], repeats: 2, titles: ['Snatch', 'Snatch'], start: [2.67, 8.13], handsPoor: true },
  'clean&jerk.json': { moves: [L('clean', 'floor', 'squat'), { type: 'jerk', style: 'split' }], repeats: 1, titles: ['Clean', 'Split jerk'] },
};
const dir = new URL('../tests/tracks/', import.meta.url);
for (const [file, want] of Object.entries(REAL)) {
  let track;
  try { track = JSON.parse(readFileSync(new URL(file, dir), 'utf8')); } catch { continue; }
  const A = analyze(track, { heightCm: HEIGHT_CM, composition: { moves: want.moves, repeats: want.repeats } });
  console.log(`\n== real: ${file}`);
  for (const r of A.reps) console.log(`  rep ${r.index + 1} ${r.title} | score ${repScore(r)} | ` + r.phases.map((p) => `${p} ${A.t[r.marks[p]].toFixed(2)}`).join(' · '));
  expect(A.reps.map((r) => r.title).join() === want.titles.join(), `reps: ${want.titles.join(', ')}`);
  want.start?.forEach((s, k) => {
    const r = A.reps[k];
    const got = r ? A.t[r.marks['pull 1']] : NaN;
    expect(Math.abs(got - s) < 0.4, `rep ${k + 1} lift-off ≈ ${s} s (got ${got.toFixed(2)})`);
    if (r) expect(A.t[r.marks.turnover] - got > 0.5, `rep ${k + 1} phases spread out, not bunched at the turnover`);
  });
  const hands = A.warnings.filter((w) => /hands/.test(w));
  expect(hands.length === (want.handsPoor ? 1 : 0), want.handsPoor ? 'warns that the hands are hard to see' : 'hands seen');
  const w = [...A.warnings.filter((x) => !/hands/.test(x)), ...A.reps.flatMap((r) => r.warnings)];
  expect(!w.length, `no other warnings ${w.join(' | ')}`);
}

// ---------------- lifter profiles (localStorage) ----------------
console.log('\n== profiles');
{
  const mem = () => {
    const m = new Map<string, string>();
    return { m, kv: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } };
  };
  const snatch: P.SavedSlots = { slots: [{ mv: 'snatch:squat', st: 'floor' }, { mv: '', st: 'floor' }], repeats: 1 };
  const cj: P.SavedSlots = { slots: [{ mv: 'clean:squat', st: 'floor' }, { mv: 'jerk:split', st: 'floor' }], repeats: 1 };
  const key = (c: P.SavedSlots) => JSON.stringify(c);

  const a = mem();
  a.m.set('liftwatch.composition', JSON.stringify(cj));
  let s = P.load(a.kv);
  expect(key(s.guest.last!) === key(cj) && !a.m.has('liftwatch.composition'), 'old remembered composition moves to the guest');
  expect(s.guest.heightCm === P.DEFAULT_HEIGHT && s.current === null, 'starts as guest with the default height');

  const tagor = P.addLifter(s, '  Tagor ', 178, snatch, 'id-t');
  P.addLifter(s, 'Anna', 165, null, 'id-a');
  expect(s.current === 'id-a' && P.active(s).heightCm === 165, 'adding a lifter selects them');
  expect(tagor.name === 'Tagor', 'name is trimmed');
  expect(P.addSaved(s, cj, key) && !P.addSaved(s, cj, key), 'saving the same composition twice keeps one');
  expect(P.active(s).saved.length === 1 && s.guest.saved.length === 0 && tagor.saved.length === 0, 'saved compositions belong to the selected lifter');
  P.updateLifter(s, 'id-a', 'Anna K', 300);
  expect(P.currentLifter(s)!.name === 'Anna K', 'rename');
  expect(P.currentLifter(s)!.heightCm === P.DEFAULT_HEIGHT, 'an impossible height falls back to the default');
  P.select(s, 'id-t');
  P.save(a.kv, s);

  s = P.load(a.kv);
  expect(s.lifters.length === 2 && s.current === 'id-t' && key(P.active(s).last!) === key(snatch), 'lifters, selection and last composition survive a reload');
  expect(s.lifters[1].saved.length === 1, 'saved compositions survive a reload');
  P.deleteLifter(s, 'id-t');
  expect(s.current === null && s.lifters.length === 1, 'deleting the selected lifter falls back to the guest');
  P.select(s, 'nobody');
  expect(s.current === null, 'selecting an unknown lifter selects the guest');
  P.removeSaved(s, 0);

  const b = mem();
  b.m.set(P.KEY, '{not json');
  s = P.load(b.kv);
  expect(s.lifters.length === 0 && s.guest.last === null, 'corrupt storage gives an empty store');
  b.m.set(P.KEY, JSON.stringify({ v: 1, current: 'x', lifters: [{ id: 'x', name: '' }, { id: 'y', name: 'Y', saved: [{ bad: 1 }, snatch] }], guest: {} }));
  s = P.load(b.kv);
  expect(s.lifters.length === 1 && s.current === null && s.lifters[0].saved.length === 1, 'drops invalid lifters and compositions');
  const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
  s = P.load(blocked);
  P.save(blocked, s);
  expect(s.lifters.length === 0, 'blocked storage does not throw');
}

console.log(ok ? '\nALL OK' : '\nSOME CHECKS FAILED');
process.exit(ok ? 0 : 1);
