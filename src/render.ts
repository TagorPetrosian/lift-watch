import type { Analysis, Pt } from './analysis';

// Keep in step with the CSS variables in style.css.
export const COLORS = {
  accent: '#34e3b0', // skeleton, markers, pass
  data: '#8b7dff', // bar height chart, bar ring
  speed: '#ff8a3d', // bar speed
  warn: '#ffc23d',
  fail: '#ff5468',
  grey: '#5b6170',
  text: '#eef1f0',
  ink: '#0d0f10',
};

function dot(ctx: CanvasRenderingContext2D, p: Pt, r: number, fill: string, stroke = COLORS.ink, lw = 2) {
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lw;
  ctx.strokeStyle = stroke;
  ctx.stroke();
}

function badge(ctx: CanvasRenderingContext2D, anchor: Pt, n: number, dx: number, u: number) {
  const at = { x: anchor.x + dx, y: anchor.y };
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 2 * u;
  ctx.beginPath();
  ctx.moveTo(anchor.x, anchor.y);
  ctx.lineTo(at.x, at.y);
  ctx.stroke();
  const h = 12 * u;
  ctx.beginPath();
  ctx.roundRect(at.x - h, at.y - h, 2 * h, 2 * h, 6 * u);
  ctx.fillStyle = COLORS.accent;
  ctx.fill();
  ctx.lineWidth = 2 * u;
  ctx.strokeStyle = COLORS.ink;
  ctx.stroke();
  ctx.fillStyle = COLORS.ink;
  ctx.font = `800 ${14 * u}px ui-rounded,"SF Pro Rounded",system-ui,sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), at.x, at.y + 1 * u);
}

/** Draws the skeleton, numbered markers, bar path and midfoot line for frame i. */
export function drawOverlay(canvas: HTMLCanvasElement, a: Analysis, i: number) {
  const dpr = window.devicePixelRatio || 1;
  const cw = canvas.clientWidth, ch = canvas.clientHeight;
  if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (i < 0 || i >= a.n) return;

  const s = canvas.width / a.width;
  const u = Math.max(0.6, canvas.width / 640); // UI unit, scales with display size
  const P = (p: Pt): Pt => ({ x: p.x * s, y: p.y * s });
  const J = a.joints;
  const g = (k: keyof typeof J) => P(J[k][i]);

  // Midfoot reference line.
  const mx = a.midfoot[i] * s;
  ctx.save();
  ctx.setLineDash([2 * u, 6 * u]);
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 2.5 * u;
  ctx.beginPath();
  ctx.moveTo(mx, 0);
  ctx.lineTo(mx, canvas.height);
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = '#fff';
  ctx.font = `600 ${14 * u}px -apple-system,system-ui,sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText('midfoot', mx + 6 * u, canvas.height - 8 * u);

  if (!a.valid[i]) return;

  // Bar path for the rep in focus (up to now).
  const r = a.reps[a.repOf[i]];
  if (r) {
    const from = Math.max(0, r.start - Math.round(a.fps * 0.3));
    for (let k = from; k <= Math.min(i, r.end); k += 2) {
      dot(ctx, P(a.bar[k]), 3.5 * u, 'rgba(235,235,235,0.9)', 'rgba(60,60,60,0.8)', 1 * u);
    }
  }

  const ear = g('ear'), sh = g('sh'), el = g('el'), hip = g('hip'), kn = g('kn'), an = g('an'), heel = g('heel'), toe = g('toe');
  const bar = P(a.bar[i]);

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 5 * u;
  ctx.beginPath();
  ctx.moveTo(bar.x, bar.y);
  ctx.lineTo(el.x, el.y);
  ctx.lineTo(sh.x, sh.y);
  ctx.lineTo(hip.x, hip.y);
  ctx.lineTo(kn.x, kn.y);
  ctx.lineTo(an.x, an.y);
  ctx.stroke();
  ctx.lineWidth = 3 * u;
  ctx.beginPath();
  ctx.moveTo(ear.x, ear.y);
  ctx.lineTo(sh.x, sh.y);
  ctx.moveTo(heel.x, heel.y);
  ctx.lineTo(toe.x, toe.y);
  ctx.stroke();

  for (const p of [sh, el, hip, kn, an]) dot(ctx, p, 5 * u, '#fff', COLORS.ink, 2 * u);
  // Current bar position.
  dot(ctx, bar, 6 * u, '#fff', COLORS.ink, 2 * u);
  ctx.beginPath();
  ctx.arc(bar.x, bar.y, 13 * u, 0, Math.PI * 2);
  ctx.strokeStyle = COLORS.data;
  ctx.lineWidth = 3 * u;
  ctx.stroke();

  // Numbered markers, pushed away from the body on the side the lifter faces.
  const off = 60 * u * a.facing;
  badge(ctx, el, 1, off, u);
  badge(ctx, { x: (sh.x + hip.x) / 2, y: (sh.y + hip.y) / 2 }, 2, off, u);
  badge(ctx, hip, 3, -off * 0.6, u);
  badge(ctx, kn, 4, off, u);
}

/** Bar height vs shoulder (top) and vertical bar speed (bottom) over the whole clip. */
export function drawChart(canvas: HTMLCanvasElement, a: Analysis, i: number) {
  const dpr = window.devicePixelRatio || 1;
  const cw = canvas.clientWidth, ch = canvas.clientHeight;
  if (canvas.width !== Math.round(cw * dpr)) {
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);

  const left = 34, right = cw - 4;
  const hTop = 10, hBot = ch * 0.62;
  const sTop = ch * 0.72, sBot = ch - 4;
  const X = (k: number) => left + ((right - left) * k) / Math.max(1, a.n - 1);

  const cm = a.chartVals.map((v) => v * 100);
  const yMax = Math.max(20, Math.ceil(Math.max(...cm) / 10) * 10);
  const yMin = Math.min(0, Math.floor(Math.min(...cm) / 10) * 10);
  const Y = (v: number) => hBot - ((v - yMin) / (yMax - yMin)) * (hBot - hTop);

  // Grid + labels
  ctx.font = '11px -apple-system,system-ui,sans-serif';
  ctx.fillStyle = '#8d9694';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  for (const v of [yMax, 0]) {
    ctx.beginPath();
    ctx.moveTo(left, Y(v));
    ctx.lineTo(right, Y(v));
    ctx.stroke();
    ctx.fillText(v > 0 ? `+${v}` : `${v}`, left - 6, Y(v));
  }
  ctx.fillText('m/s', left - 6, (sTop + sBot) / 2);

  // Rep labels
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  for (const r of a.reps) ctx.fillText(String(r.index + 1), X(r.start) + 2, hTop - 8);

  const path = (from: number, to: number) => {
    ctx.beginPath();
    for (let k = from; k <= to; k++) (k === from ? ctx.moveTo : ctx.lineTo).call(ctx, X(k), Y(cm[k]));
  };
  // future (grey)
  path(i, a.n - 1);
  ctx.strokeStyle = '#4a5155';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // past (filled)
  if (i > 0) {
    path(0, i);
    ctx.lineTo(X(i), Y(yMin));
    ctx.lineTo(X(0), Y(yMin));
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, hTop, 0, hBot);
    grad.addColorStop(0, 'rgba(139,125,255,0.5)');
    grad.addColorStop(1, 'rgba(139,125,255,0.04)');
    ctx.fillStyle = grad;
    ctx.fill();
    path(0, i);
    ctx.strokeStyle = COLORS.data;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Speed strip
  const vMax = Math.max(0.5, ...a.speed.map(Math.abs));
  const S = (v: number) => sTop + (sBot - sTop) * (1 - Math.max(0, v) / vMax);
  const SN = (v: number) => sTop + (sBot - sTop) * (Math.max(0, -v) / vMax) * 0.4 + 0;
  const base = sBot;
  for (let k = 0; k < a.n; k++) {
    const v = a.speed[k];
    const x = X(k), w = Math.max(1, (right - left) / a.n + 0.5);
    if (v > 0) {
      ctx.fillStyle = k <= i ? COLORS.speed : 'rgba(255,138,61,0.28)';
      ctx.fillRect(x, S(v), w, base - S(v));
    } else {
      ctx.fillStyle = k <= i ? 'rgba(220,225,235,0.7)' : 'rgba(220,225,235,0.18)';
      ctx.fillRect(x, sTop, w, SN(v) - sTop);
    }
  }

  // Playhead
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(X(i), hTop - 6);
  ctx.lineTo(X(i), sBot);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(X(i), Y(cm[i]), 4.5, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.data;
  ctx.fill();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

/** Inverse of the chart's x mapping, for click-to-seek. */
export function chartFrameAt(canvas: HTMLCanvasElement, a: Analysis, clientX: number): number {
  const rect = canvas.getBoundingClientRect();
  const left = 34, right = rect.width - 4;
  const f = (clientX - rect.left - left) / (right - left);
  return Math.max(0, Math.min(a.n - 1, Math.round(f * (a.n - 1))));
}
