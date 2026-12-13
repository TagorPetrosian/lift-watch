// Synthetic lifts generated with a small 2D body model (leg + arm IK driven by keyframes),
// used to sanity-check rep detection, phases, metrics and checks for every exercise.
// Run: npm test
import { analyze, repScore, EXERCISES, type ExerciseId } from '../src/analysis.ts';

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

const SCENARIOS: { ex: ExerciseId; reps: number; repLen: number; kfs: KF[]; liftoff: number; pressRack?: boolean }[] = [
  {
    ex: 'push-press', reps: 3, repLen: 3.2, liftoff: 0.3, pressRack: true,
    kfs: [[0, 0.98, 0, PRESS_RACK], [0.3, 0.98, 0, PRESS_RACK], [0.6, 0.9, 0, PRESS_RACK, -0.05], [0.75, 0.98, 0, { sh: [0.1, 0.03] }],
      [1.5, 0.98, 0, OH], [1.8, 0.98, 0, OH], [2.6, 0.98, 0, PRESS_RACK], [3.2, 0.98, 0, PRESS_RACK]],
  },
  {
    ex: 'snatch', reps: 2, repLen: 5.5, liftoff: 0.5,
    kfs: [[0, 0.54, 55, { abs: [0.22, 0.018] }, -0.39], [0.5, 0.54, 55, { abs: [0.22, 0.018] }, -0.39], [1.0, 0.8, 50, { abs: [0.56, -0.02] }, -0.37],
      [1.3, 1.02, -5, { abs: [0.95, 0] }], [1.5, 0.8, 5, { abs: [1.3, 0.02] }], [1.8, 0.45, 15, { sh: [0.6, 0.085] }],
      [2.2, 0.45, 15, { sh: [0.6, 0.085] }], [3.0, 0.98, 0, OH], [4.0, 0.98, 0, OH], [4.6, 0.98, 10, { abs: [0.9, 0.05] }],
      [5.5, 0.98, 10, { abs: [0.9, 0.05] }]],
  },
  {
    ex: 'clean-jerk', reps: 2, repLen: 8.5, liftoff: 0.5,
    kfs: [[0, 0.54, 55, { abs: [0.22, 0.018] }, -0.39], [0.5, 0.54, 55, { abs: [0.22, 0.018] }, -0.39], [1.0, 0.8, 50, { abs: [0.56, -0.02] }, -0.37],
      [1.3, 1.02, -5, { abs: [0.85, 0] }], [1.5, 0.8, 10, { abs: [1.25, 0.03] }], [1.75, 0.45, 20, RACK], [2.0, 0.45, 20, RACK],
      [2.8, 0.98, 0, RACK], [3.8, 0.98, 0, RACK], [4.1, 0.81, 0, RACK, -0.05], [4.3, 1.02, 0, { sh: [0.2, 0.05] }],
      [4.55, 0.8, 0, OH], [5.4, 0.98, 0, OH], [6.4, 0.98, 0, OH], [7.0, 0.98, 10, { abs: [0.9, 0.05] }], [8.5, 0.98, 10, { abs: [0.9, 0.05] }]],
  },
];

let ok = true;
const expect = (cond: boolean, msg: string) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) ok = false;
};

for (const sc of SCENARIOS) {
  const A = analyze(simulate(sc.kfs, sc.reps, sc.repLen, sc.pressRack), { heightCm: HEIGHT_CM, exercise: sc.ex });
  console.log(`\n== ${sc.ex}: side=${A.side} facing=${A.facing} pxPerM=${A.pxPerM.toFixed(0)} reps=${A.reps.length}`);
  expect(Math.abs(A.pxPerM - PPM) / PPM < 0.06, 'scale within 6%');
  expect(A.reps.length === sc.reps, `found ${sc.reps} reps`);
  for (const r of A.reps) {
    const phases = EXERCISES[sc.ex].phases.filter((p) => r.marks[p] != null);
    console.log(`  rep ${r.index + 1} score ${repScore(r)} | ` + phases.map((p) => `${p} ${A.t[r.marks[p]].toFixed(2)}`).join(' · ') + ` · end ${A.t[r.end].toFixed(2)}`);
    console.log('    ' + r.metrics.map((m) => `${m.label}=${m.display}`).join(' | '));
    console.log('    ' + r.checks.map((c) => `${c.id}=${c.display}:${c.status}`).join('  '));
    const fr = phases.map((p) => r.marks[p]);
    expect(fr.every((f, k) => k === 0 || f > fr[k - 1]) && r.end > fr[fr.length - 1], 'phases strictly ordered');
    const expectedStart = 0.4 + r.index * sc.repLen + sc.liftoff;
    expect(Math.abs(A.t[r.start] - expectedStart) < 0.2, `rep starts ≈ ${expectedStart.toFixed(2)} s (got ${A.t[r.start].toFixed(2)})`);
    expect((repScore(r) ?? 0) >= 80, 'clean synthetic rep scores ≥ 80');
  }
  if (sc.ex === 'snatch') {
    for (const r of A.reps) expect(A.knee[r.marks.recover] < 100, 'snatch caught in a deep squat (knee < 100°)');
  }
  if (sc.ex === 'clean-jerk') {
    for (const r of A.reps) {
      const dip = r.metrics.find((m) => m.id === 'jerk-dip')!.value;
      expect(Math.abs(dip - 0.17) < 0.03, `jerk dip ≈ 17 cm (got ${(dip * 100).toFixed(1)})`);
      expect(Math.abs(A.t[r.marks.dip] - (0.4 + r.index * sc.repLen + 3.8)) < 0.2, 'jerk dip starts ≈ 3.8 s into the rep');
    }
  }
}
console.log(ok ? '\nALL OK' : '\nSOME CHECKS FAILED');
process.exit(ok ? 0 : 1);
