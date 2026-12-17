import {
  analyze, repScore, validateComposition, compositionTitle, START_LABEL, MAX_MOVES, MAX_REPEATS,
  type Analysis, type PressId, type Composition, type Move, type LiftStart, type Finish,
} from './analysis';
import { extractPose, loadModel, modelStatus, type ModelSize, type PoseTrack } from './pose';
import { drawChart, drawOverlay, chartFrameAt, COLORS } from './render';
import { SOURCES, BASIS_LABEL, type SourceId } from './sources';
import * as P from './profiles';
import { version as VERSION } from '../package.json';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const screens = { start: $('start'), processing: $('processing'), viewer: $('viewer') };
function show(name: keyof typeof screens) {
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('hidden', k !== name);
}

// ---------------- version + build tag + ?debug log ----------------
const BUILD = (import.meta.env.VITE_BUILD as string | undefined)?.slice(0, 7) ?? 'dev';
$('build').textContent = `v${VERSION} · build ${BUILD}`;
/** With ?debug in the URL, a log panel shows each step, errors and a heartbeat (it stops if the page freezes). */
const debugLog: (msg: string) => void = (() => {
  if (!new URLSearchParams(location.search).has('debug')) return () => {};
  const el = document.createElement('pre');
  el.className = 'debug-log';
  document.body.appendChild(el);
  const t0 = performance.now();
  const lines: string[] = [];
  const hb = document.createElement('div');
  el.before(hb);
  hb.className = 'debug-beat';
  let beats = 0;
  setInterval(() => (hb.textContent = `heartbeat ${++beats}`), 500);
  const log = (m: string) => {
    lines.push(`${((performance.now() - t0) / 1000).toFixed(1)}s ${m}`);
    el.textContent = lines.slice(-14).join('\n');
  };
  log(`v${VERSION} · build ${BUILD} · ${navigator.userAgent}`);
  addEventListener('error', (e) => log(`ERROR ${e.message}`));
  addEventListener('unhandledrejection', (e) => log(`REJECTED ${(e.reason as Error)?.message ?? e.reason}`));
  return log;
})();

const video = $<HTMLVideoElement>('video');
const overlay = $<HTMLCanvasElement>('overlay');
const chart = $<HTMLCanvasElement>('chart');
let A: Analysis | null = null;
let track: PoseTrack | null = null;
let fileName = '';
let videoUrl = '';
let abort: AbortController | null = null;

// ---------------- import ----------------
const drop = $('drop');
const fileInput = $<HTMLInputElement>('file');
fileInput.addEventListener('change', () => fileInput.files?.[0] && run(fileInput.files[0]));
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer?.files[0];
  if (f) run(f);
});

// ---------------- composition ----------------
// The lifter says what they lifted; the analysis follows that instead of guessing.
const MOVE_CHOICES: { group: string; items: [key: string, label: string][] }[] = [
  { group: 'Snatch', items: [['snatch:squat', 'Snatch'], ['snatch:power', 'Power snatch'], ['snatch:pull', 'Snatch pull'], ['ohs', 'Overhead squat']] },
  {
    group: 'Clean & jerk',
    items: [['clean:squat', 'Clean'], ['clean:power', 'Power clean'], ['clean:pull', 'Clean pull'], ['fs', 'Front squat'],
      ['dip', 'Dip'], ['jerk:split', 'Split jerk'], ['jerk:push', 'Push / power jerk']],
  },
];
const START_CHOICES: [LiftStart, string][] = [
  ['floor', 'From the floor'], ['below-knee', 'Hang, below the knee'], ['above-knee', 'Hang, above the knee'], ['hip', 'Hang, from the hip'],
];
function toMove(key: string, start: LiftStart): Move | null {
  const [a, b] = key.split(':');
  if (a === 'snatch' || a === 'clean') return { type: 'lift', lift: a, start, finish: b as Finish };
  if (a === 'jerk') return { type: 'jerk', style: b as 'split' | 'push' };
  if (a === 'ohs') return { type: 'overhead-squat' };
  if (a === 'fs') return { type: 'front-squat' };
  if (a === 'dip') return { type: 'dip' };
  return null;
}

const slots: { row: HTMLElement; mv: HTMLSelectElement; st: HTMLSelectElement }[] = [];
const repeatsSel = $<HTMLSelectElement>('opt-repeats');
let composition: Composition = { moves: [], repeats: 1 };
let composeErrors: string[] = [];

function buildComposer() {
  const box = $('compose-slots');
  for (let k = 0; k < MAX_MOVES; k++) {
    const row = document.createElement('div');
    row.className = 'slot';
    const num = document.createElement('span');
    num.className = 'n';
    num.textContent = String(k + 1);
    const mv = document.createElement('select');
    mv.setAttribute('aria-label', `Movement ${k + 1}`);
    if (k > 0) mv.add(new Option(k === 1 ? '+ add a movement' : '+ add a third movement', ''));
    for (const g of MOVE_CHOICES) {
      const og = document.createElement('optgroup');
      og.label = g.group;
      for (const [key, label] of g.items) og.appendChild(new Option(label, key));
      mv.appendChild(og);
    }
    const st = document.createElement('select');
    st.setAttribute('aria-label', `Movement ${k + 1} start`);
    for (const [key, label] of START_CHOICES) st.add(new Option(label, key));
    row.append(num, mv, st);
    box.appendChild(row);
    mv.addEventListener('change', onCompose);
    st.addEventListener('change', onCompose);
    slots.push({ row, mv, st });
  }
  for (let r = 1; r <= MAX_REPEATS; r++) repeatsSel.add(new Option(r === 1 ? 'Once' : `${r} times`, String(r)));
  repeatsSel.addEventListener('change', onCompose);
  applyBucket();
}

/** Composer state as stored in a profile. */
const currentSlots = (): P.SavedSlots =>
  ({ slots: slots.map((s) => ({ mv: s.mv.value, st: s.st.value })), repeats: Number(repeatsSel.value) || 1 });

/** Stored slots as a composition: the movements up to the first empty slot, as onCompose reads them. */
function toComposition(c: P.SavedSlots): Composition {
  const moves: Move[] = [];
  for (const p of c.slots) {
    const m = toMove(p.mv, p.st as LiftStart);
    if (!m) break;
    moves.push(m);
  }
  return { moves, repeats: c.repeats };
}
const compKey = (c: P.SavedSlots) => JSON.stringify(toComposition(c));

function applySlots(c: P.SavedSlots | null) {
  slots.forEach((s, k) => {
    s.mv.value = c?.slots[k]?.mv ?? '';
    s.st.value = c?.slots[k]?.st ?? 'floor';
  });
  repeatsSel.value = String(c?.repeats ?? 1);
  if (!slots[0].mv.value) slots[0].mv.value = 'snatch:squat';
  onCompose();
}

function onCompose() {
  // A movement slot shows once the one before it is filled; the start only applies to snatches and cleans.
  let open = true;
  const moves: Move[] = [];
  for (const s of slots) {
    s.row.classList.toggle('hidden', !open);
    const m: Move | null = open ? toMove(s.mv.value, s.st.value as LiftStart) : null;
    s.st.classList.toggle('hidden', m?.type !== 'lift');
    if (m) moves.push(m);
    open = open && !!m;
  }
  composition = { moves, repeats: Number(repeatsSel.value) || 1 };
  composeErrors = validateComposition(composition);
  $('compose-summary').textContent = composeErrors.length ? '' : compositionTitle(composition);
  const errs = $('compose-err');
  errs.replaceChildren(...composeErrors.map((e) => Object.assign(document.createElement('li'), { textContent: e })));
  drop.classList.toggle('disabled', composeErrors.length > 0);
  fileInput.disabled = composeErrors.length > 0;
  P.active(store).last = currentSlots();
  P.save(kv, store);
  renderSaved();
}

// ---------------- lifters + saved compositions (this device only) ----------------
const kv: P.KV = (() => {
  try { return localStorage; } catch { /* blocked: keep it for this visit only */ }
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
})();
const store = P.load(kv);
const heightIn = $<HTMLInputElement>('opt-height');
const lifterForm = $<HTMLFormElement>('lifter-form');
let editing: string | null = null; // lifter id being edited; null when adding

function chip(label: string, cls = 'chip'): HTMLButtonElement {
  return Object.assign(document.createElement('button'), { type: 'button', className: cls, textContent: label });
}

/** Fills height and composition from the selected lifter (or the guest). */
function applyBucket() {
  const b = P.active(store);
  heightIn.value = String(b.heightCm);
  applySlots(b.last);
  renderLifters();
}

function renderLifters() {
  const box = $('lifter-chips');
  const cur = store.current;
  const chips = store.lifters.map((l) => {
    const c = chip('', l.id === cur ? 'chip on' : 'chip');
    const name = Object.assign(document.createElement('span'), { textContent: l.name });
    const h = Object.assign(document.createElement('small'), { textContent: String(l.heightCm) });
    c.append(name, h);
    c.title = l.id === cur ? 'Tap again for no lifter. Right-click or long-press to edit.' : `Select ${l.name}`;
    if (l.id === cur) {
      const ed = Object.assign(document.createElement('span'), { className: 'x', textContent: '✎', title: `Edit ${l.name}` });
      ed.setAttribute('role', 'button');
      ed.setAttribute('aria-label', `Edit ${l.name}`);
      ed.addEventListener('click', (e) => { e.stopPropagation(); openLifterForm(l.id); });
      c.append(ed);
    }
    c.addEventListener('click', () => {
      P.select(store, l.id === cur ? null : l.id);
      P.save(kv, store);
      closeLifterForm();
      applyBucket();
    });
    c.addEventListener('contextmenu', (e) => { e.preventDefault(); openLifterForm(l.id); });
    let press: number | undefined;
    c.addEventListener('touchstart', () => { press = window.setTimeout(() => openLifterForm(l.id), 600); }, { passive: true });
    for (const ev of ['touchend', 'touchmove', 'touchcancel']) c.addEventListener(ev, () => clearTimeout(press));
    return c;
  });
  const add = chip(store.lifters.length ? '+ Add' : '+ Save yourself as a lifter', 'chip add');
  add.addEventListener('click', () => openLifterForm(null));
  box.replaceChildren(...chips, add);
}

function openLifterForm(id: string | null) {
  editing = id;
  const l = id ? store.lifters.find((x) => x.id === id) : null;
  $('lifter-form-title').textContent = l ? `Edit ${l.name}` : 'Saves a name and height on this device, with their compositions.';
  $<HTMLInputElement>('lf-name').value = l?.name ?? '';
  $<HTMLInputElement>('lf-height').value = String(l?.heightCm ?? (Number(heightIn.value) || P.DEFAULT_HEIGHT));
  $('lf-delete').classList.toggle('hidden', !l);
  lifterForm.classList.remove('hidden');
  $<HTMLInputElement>('lf-name').focus();
}
function closeLifterForm() {
  lifterForm.classList.add('hidden');
  editing = null;
}
lifterForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('lf-name').value.trim();
  const h = Number($<HTMLInputElement>('lf-height').value);
  if (!name) return;
  if (editing) P.updateLifter(store, editing, name, h);
  else P.addLifter(store, name, h, currentSlots());
  P.save(kv, store);
  closeLifterForm();
  applyBucket();
});
$('lf-cancel').addEventListener('click', closeLifterForm);
$('lf-delete').addEventListener('click', () => {
  const l = store.lifters.find((x) => x.id === editing);
  if (!l || !confirm(`Delete ${l.name} and their saved compositions from this device?`)) return;
  P.deleteLifter(store, l.id);
  P.save(kv, store);
  closeLifterForm();
  applyBucket();
});
// Changing the height on the start screen updates the selected lifter (or the guest's remembered height).
heightIn.addEventListener('change', () => {
  const h = Number(heightIn.value);
  if (!(h >= 120 && h <= 230)) return;
  P.active(store).heightCm = Math.round(h);
  P.save(kv, store);
  renderLifters();
});

function renderSaved() {
  const b = P.active(store);
  const now = compKey(currentSlots());
  const chips = b.saved.map((c, k) => {
    const el = chip('', compKey(c) === now ? 'chip on' : 'chip');
    const label = Object.assign(document.createElement('span'), { textContent: compositionTitle(toComposition(c)) });
    const x = Object.assign(document.createElement('span'), { className: 'x', textContent: '×', title: 'Remove' });
    x.setAttribute('role', 'button');
    x.setAttribute('aria-label', `Remove ${label.textContent}`);
    x.addEventListener('click', (e) => {
      e.stopPropagation();
      P.removeSaved(store, k);
      P.save(kv, store);
      renderSaved();
    });
    el.append(label, x);
    el.addEventListener('click', () => applySlots(c));
    return el;
  });
  const add = chip('☆ Save this', 'chip add');
  add.disabled = composeErrors.length > 0 || b.saved.some((c) => compKey(c) === now) || b.saved.length >= P.MAX_SAVED;
  add.addEventListener('click', () => {
    if (P.addSaved(store, currentSlots(), compKey)) P.save(kv, store);
    renderSaved();
  });
  $('saved-chips').replaceChildren(...chips, add);
}

buildComposer();

async function run(file: File) {
  if (composeErrors.length) return;
  fileName = file.name;
  debugLog(`file ${file.name} · ${file.type || '?'} · ${(file.size / 1e6).toFixed(1)} MB`);
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  videoUrl = URL.createObjectURL(file);
  const fps = Number($<HTMLSelectElement>('opt-fps').value);
  const model = $<HTMLSelectElement>('opt-model').value as ModelSize;

  show('processing');
  const label = $('proc-label');
  const bar = $('proc-bar');
  const preview = $('proc-preview');
  preview.innerHTML = '';
  bar.style.width = '0%';
  abort = new AbortController();
  // Until the first frame is done, say which step we're waiting on (and for how long).
  let stage: 'video' | 'model' | 'first-frame' = 'video';
  let stageAt = performance.now();
  const showLoad = () => {
    const st = modelStatus(model);
    const waited = (performance.now() - stageAt) / 1000;
    let text =
      stage === 'video' ? 'Opening video…'
      : stage === 'model' ? modelLabel(model)
      : 'Analysing the first frame…';
    if (stage === 'model' && st.state === 'downloading') bar.style.width = `${Math.min(100, (100 * st.loaded) / st.total)}%`;
    if (waited > 8 && !(stage === 'model' && st.state === 'downloading')) text += ` (${waited.toFixed(0)} s)`;
    if (waited > 20 && stage === 'first-frame') text += '. The first frame is slow on some phones while the GPU warms up';
    label.textContent = text;
  };
  showLoad();
  let loadTimer: number | undefined = window.setInterval(showLoad, 150);
  let t0 = 0;
  try {
    track = await extractPose(videoUrl, {
      fps, model, signal: abort.signal,
      onStage(s) {
        debugLog(`stage ${s} · model ${modelStatus(model).state}`);
        stage = s;
        stageAt = performance.now();
        if (s === 'first-frame') t0 = performance.now();
        showLoad();
      },
      onProgress(done, total, canvas, lm) {
        if (loadTimer) { clearInterval(loadTimer); loadTimer = undefined; debugLog('first frame done'); }
        if (!preview.firstChild) preview.appendChild(canvas);
        if (lm) {
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = COLORS.accent;
          for (const p of lm) if (p.v > 0.5) ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
        }
        bar.style.width = `${(100 * done) / total}%`;
        const el = Math.max(0.001, (performance.now() - t0) / 1000);
        const eta = (el / done) * (total - done);
        label.textContent = `Tracking pose: frame ${done} / ${total} · ${eta.toFixed(0)} s left`;
      },
    });
    reanalyze();
  } catch (e) {
    clearInterval(loadTimer);
    debugLog(`failed: ${(e as Error).message}`);
    if ((e as Error).name !== 'AbortError') {
      console.error(e);
      alert(`Analysis failed: ${(e as Error).message}`);
    }
    show('start');
  }
}
$('proc-cancel').addEventListener('click', () => abort?.abort());

// The start screen only offers the Olympic lifts; the press analysis stays available through `press`.
function reanalyze(what: Composition | PressId = composition) {
  if (!track) return;
  const heightCm = Number(heightIn.value) || P.DEFAULT_HEIGHT;
  A = analyze(track, typeof what === 'string' ? { heightCm, press: what } : { heightCm, composition: what });
  console.info('analysis', A);
  openViewer();
}

// Dev only: open the viewer on a saved pose track without re-running the pose model, analysed with the
// composition on the start screen (or a press), e.g.
// __liftwatch.loadTrack(await (await fetch('/dev-tracks/s0.json')).json()).
if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__liftwatch = {
    loadTrack(t: PoseTrack, what?: Composition | PressId) {
      track = t;
      fileName = `${typeof what === 'string' ? what : 'track'}.json`;
      reanalyze(what);
    },
    /** The pose track of the last video, e.g. to save it as a test case in tests/tracks/. */
    lastTrack: () => track,
  };
}

// ---------------- viewer ----------------
// Phones (portrait) stack the video over the panel; must match the 760px breakpoint in style.css.
const phone = matchMedia('(max-width: 760px)');
// Share of the screen height the video area gets on a phone; the ⤢ button toggles it.
let videoShare = 0.5;

function layout() {
  if (!A) return;
  const wrap = $('vwrap');
  const panel = document.querySelector<HTMLElement>('.panel')!;
  const transportH = (document.querySelector('.transport') as HTMLElement).offsetHeight;
  let availW: number, availH: number;
  if (phone.matches) {
    const safeTop = parseFloat(getComputedStyle(document.querySelector('.stage')!).paddingTop) || 0;
    availW = innerWidth;
    availH = innerHeight * videoShare - transportH - safeTop;
  } else {
    availW = innerWidth - 32 - 12 - panel.offsetWidth;
    availH = innerHeight - 32 - transportH;
  }
  const s = Math.min(availW / A.width, availH / A.height);
  const h = Math.floor(A.height * s);
  wrap.style.width = `${Math.floor(A.width * s)}px`;
  wrap.style.height = `${h}px`;
  panel.style.height = phone.matches ? '' : `${h + transportH}px`;
  render(true);
}
addEventListener('resize', layout);

$('grow').addEventListener('click', () => {
  videoShare = videoShare === 0.5 ? 0.7 : 0.5;
  layout();
});

// Card tabs (phones): tap to jump, swipe to move; the tab follows the swipe.
const cards = $('cards');
const navBtns = [...document.querySelectorAll<HTMLButtonElement>('#card-nav button')];
navBtns.forEach((b) =>
  b.addEventListener('click', () => cards.scrollTo({ left: Number(b.dataset.card) * cards.clientWidth, behavior: 'smooth' })),
);
cards.addEventListener('scroll', () => {
  const k = Math.round(cards.scrollLeft / Math.max(1, cards.clientWidth));
  navBtns.forEach((b, j) => b.classList.toggle('on', j === k));
}, { passive: true });

// Phones get the faster model by default: heavy is slow on a phone CPU/GPU.
if (phone.matches) $<HTMLSelectElement>('opt-model').value = 'full';

// ---------------- model preloading ----------------
// Start downloading the chosen model as soon as the page opens, so it's ready (or close) by the
// time a video is picked. Downloaded models are kept in Cache Storage for later visits.
const modelSelect = $<HTMLSelectElement>('opt-model');
const mb = (b: number) => (b / 1e6).toFixed(b < 1e7 ? 1 : 0);
function modelLabel(m: ModelSize): string {
  const st = modelStatus(m);
  switch (st.state) {
    case 'downloading': return `Downloading pose model: ${mb(st.loaded)} / ${mb(st.total)} MB`;
    case 'starting': return 'Starting pose model…';
    case 'ready': return st.fromCache ? 'Pose model ready (saved on this device)' : 'Pose model ready';
    case 'error': return 'Pose model failed to load: check the connection, it will retry when you pick a video';
    default: return 'Loading pose model…';
  }
}
let statusTimer = 0;
function preload() {
  const m = modelSelect.value as ModelSize;
  loadModel(m).catch((e) => console.warn('model preload failed', e));
  clearInterval(statusTimer);
  const el = $('model-status');
  const tick = () => {
    const st = modelStatus(m);
    el.textContent = modelLabel(m);
    el.className = `hint model-status ${st.state}`;
    if (st.state === 'ready' || st.state === 'error') clearInterval(statusTimer);
  };
  tick();
  statusTimer = window.setInterval(tick, 200);
}
modelSelect.addEventListener('change', preload);
preload();

function openViewer() {
  if (!A) return;
  show('viewer');
  video.src = videoUrl;
  video.currentTime = 0;
  $('chart-label').textContent = A.chartLabel;
  tabsRep = undefined;
  buildPhaseTabs(-1);
  buildRepCards();
  lastPhase = undefined;
  cards.scrollLeft = 0;
  layout();
  startLoop();
}

const fmtClock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const frameAt = (t: number) => (A ? Math.max(0, Math.min(A.n - 1, Math.round(t * A.fps))) : 0);

// Each rep can be a different lift (hang, power, clean only, jerk only...), so the title and phase
// chips follow the rep in view.
let tabsRep: number | undefined;
function buildPhaseTabs(ri: number) {
  if (ri === tabsRep) return;
  tabsRep = ri;
  const rep = A!.reps[ri];
  // "Hang power snatch, from above the knee": the hang level goes in the line below (see render).
  $('ex-title').textContent = rep ? rep.title.split(', ')[0] : A!.title;
  const box = $('phases');
  box.innerHTML = '';
  lastPhase = undefined;
  for (const p of rep?.phases ?? []) {
    const b = document.createElement('button');
    b.dataset.p = p;
    b.textContent = p;
    b.addEventListener('click', () => {
      if (!A) return;
      const r = A.reps[A.repOf[frameAt(video.currentTime)]];
      if (!r || r.marks[p] == null) return;
      video.pause();
      seekFrame(r.marks[p]);
    });
    box.appendChild(b);
  }
}

function buildRepCards() {
  const box = $('reps');
  box.innerHTML = '';
  const reps = A!.reps;
  box.style.gridTemplateColumns = `repeat(${Math.max(3, Math.min(reps.length, 5))}, 1fr)`;
  if (!reps.length) {
    box.innerHTML = `<div class="muted" style="grid-column:1/-1">${
      A!.kind === 'oly'
        ? 'None of the movements you entered were found. Check the composition matches the video, filmed from the side with the whole body in frame.'
        : 'No reps detected: the bar has to go from the shoulders to overhead.'
    }</div>`;
  }
  // In a composition of several movements, "2.3" is the 3rd movement of the 2nd time through.
  const multi = (A!.composition?.moves.length ?? 1) > 1;
  reps.forEach((r, k) => {
    const b = document.createElement('button');
    b.className = 'rep';
    b.title = r.title + (r.warnings.length ? `\n⚠ ${r.warnings.join('\n⚠ ')}` : '');
    const name = multi ? `${r.group + 1}.${r.slot + 1}` : `rep ${k + 1}`;
    b.innerHTML = `<div class="rt"><span>${name}${r.warnings.length ? ' <b class="rw">!</b>' : ''}</span><span class="rs">–</span></div><div class="ticks">${r.checks.map(() => '<i></i>').join('')}</div>`;
    b.addEventListener('click', () => seekFrame(r.start));
    box.appendChild(b);
  });
}

function seekFrame(i: number) {
  if (!A) return;
  // A hair past the analysed timestamp: the video shows the frame we analysed and frameAt() rounds back to i.
  video.currentTime = A.t[i] + 0.1 / A.fps;
  render(true);
}

let lastFrame = -1;
// Set by "Show this moment": while the video sits on that frame, the check or number it came from
// shows its result even if it would normally still be "waiting".
let focus: { key: string; frame: number } | null = null;
function jumpTo(key: string, frame: number) {
  if (!A) return;
  video.pause();
  focus = { key, frame };
  seekFrame(frame);
}
const fmtMoment = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
let lastPhase: string | undefined;
function render(force = false) {
  if (!A) return;
  const i = frameAt(video.currentTime);
  if (i === lastFrame && !force) return;
  lastFrame = i;
  if (focus && focus.frame !== i) focus = null;
  const a = A;
  const ri = a.repOf[i];
  const rep = a.reps[ri];
  buildPhaseTabs(ri);

  drawOverlay(overlay, a, i);
  drawChart(chart, a, i);
  $('clock').textContent = fmtClock(video.currentTime);
  $<HTMLInputElement>('scrub').value = String(Math.round((1000 * video.currentTime) / (a.duration || 1)));
  $('chart-time').textContent = `${a.t[i].toFixed(1)} of ${a.duration.toFixed(0)} s`;
  const who = P.currentLifter(store);
  $('ex-sub').textContent = (who ? `${who.name} · ` : '') + (rep ? subtitle(a, rep) : 'side view, nothing found');
  const warns = [...(rep?.warnings ?? []), ...a.warnings];
  const warnEl = $('warn');
  setHTML(warnEl, warns.map((w) => `<li>${esc(w)}</li>`).join(''));
  warnEl.classList.toggle('hidden', !warns.length);

  const sc = rep ? repScore(rep, i) : null;
  $('score').textContent = sc == null ? '–' : String(sc);

  const ph = a.phase[i];
  document.querySelectorAll<HTMLButtonElement>('#phases button').forEach((b) => b.classList.toggle('on', b.dataset.p === ph));
  if (ph !== lastPhase) {
    lastPhase = ph;
    // On phones the chips scroll sideways: keep the current phase in view.
    const box = $('phases');
    const on = box.querySelector<HTMLElement>('button.on');
    if (on && box.scrollWidth > box.clientWidth) {
      box.scrollTo({ left: on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2, behavior: 'smooth' });
    }
  }

  // Rep cards
  document.querySelectorAll<HTMLElement>('#reps .rep').forEach((el, k) => {
    const r = a.reps[k];
    el.classList.toggle('on', k === ri);
    const s = repScore(r, i);
    el.querySelector('.rs')!.textContent = s == null ? '–' : String(s);
    el.querySelectorAll<HTMLElement>('.ticks i').forEach((t, ci) => {
      const c = r.checks[ci];
      t.style.background = c.at <= i ? ({ pass: COLORS.accent, warn: COLORS.warn, fail: COLORS.fail })[c.status] : '';
    });
  });

  // Speed
  const v = a.speed[i];
  $('speed').textContent = Math.abs(v) < 0.02 ? '0.00' : Math.abs(v).toFixed(2);
  $('speed-state').textContent = Math.abs(v) < 0.05 ? 'bar still' : v > 0 ? 'bar moving up' : 'bar moving down';

  // Rep numbers (shown once that part of the rep has happened)
  const nums = $('nums');
  $('nums-title').textContent = rep ? `Rep ${ri + 1} numbers` : 'Rep numbers';
  if (rep) {
    setHTML(nums, rep.metrics
      .map((m) => {
        const ref = m.ref ? `<div class="ref">${m.refSource ? srcLink(m.refSource, m.ref) : m.ref}</div>` : '';
        const f = m.frame ?? m.at;
        const known = i >= m.at || focus?.key === `m:${m.id}`;
        return `<div class="metric${focus?.key === `m:${m.id}` ? ' focus' : ''}" data-id="${m.id}" title="Show this moment (${fmtMoment(a.t[f])})"><div class="k">${m.label}<span class="go">▶ ${fmtMoment(a.t[f])}</span></div><div class="v">${known ? m.display : '…'}</div>${ref}</div>`;
      })
      .join(''));
  } else nums.innerHTML = '<div class="muted">–</div>';

  // Live values
  const torso = a.torso[i];
  const sign = (v: number) => (v >= 0 ? '+' : '');
  const barMid: [string, string, string] = ['accent', a.barFwd[i] < 0 ? 'Bar behind midfoot' : 'Bar in front of midfoot', `${Math.abs(a.barFwd[i] * 100).toFixed(0)} cm`];
  const live: [string, string, string][] =
    a.kind === 'press'
      ? [
          ['1', 'Elbow', `${a.elbow[i].toFixed(0)}°`],
          ['2', torso < 0 ? 'Torso back' : 'Torso forward', `${Math.abs(torso).toFixed(0)}°`],
          ['3', 'Low back vs start', `${((a.hipFwd[i] - (rep ? a.hipFwd[rep.start] : a.hipFwd[0])) * 1000).toFixed(0)} mm`],
          ['4', 'Knee', `${a.knee[i].toFixed(0)}°`],
          ['', 'Forearm from vertical', `${a.forearm[i].toFixed(0)}°`],
          barMid,
          ['', 'Bar vs shoulder', `${sign(a.barH[i])}${(a.barH[i] * 100).toFixed(0)} cm`],
        ]
      : [
          ['1', 'Elbow', `${a.elbow[i].toFixed(0)}°`],
          ['2', torso < 0 ? 'Torso back' : 'Torso forward', `${Math.abs(torso).toFixed(0)}°`],
          ['3', 'Hip angle', `${a.hipAng[i].toFixed(0)}°`],
          ['4', 'Knee', `${a.knee[i].toFixed(0)}°`],
          ['', 'Hip height', `${(a.hipH[i] * 100).toFixed(0)} cm`],
          barMid,
          ['', 'Bar height', `${(a.barFloor[i] * 100).toFixed(0)} cm`],
          ['', 'Bar vs shoulder', `${sign(a.barH[i])}${(a.barH[i] * 100).toFixed(0)} cm`],
        ];
  $('live').innerHTML = live
    .map(([n, k, val]) => `<li><span class="n ${/\d/.test(n) ? '' : 'small ' + n}">${/\d/.test(n) ? n : ''}</span><span>${k}</span><span class="v">${val}</span></li>`)
    .join('');

  // Checks
  $('checks-title').textContent = rep ? `Rep ${ri + 1} checks` : 'Rep checks';
  setHTML($('checks'), rep
    ? rep.checks
        .map((c) => {
          const focused = focus?.key === `c:${c.id}`;
          const known = c.at <= i || focused;
          const open = openCheck === c.id;
          const detail = open
            ? `<div class="detail">
                 ${known ? `<p class="dcue">${esc(c.cue)}</p>` : ''}
                 <p>${esc(c.why)}</p>
                 <p class="muted">${esc(c.limit)} · <span class="basis ${c.basis}">${BASIS_LABEL[c.basis]}</span></p>
                 <p class="srcs">${c.sources.length ? 'Sources: ' + c.sources.map((s) => srcLink(s)).join(' · ') : '<span class="muted">No published source: general coaching practice</span>'}</p>
                 <p><button class="jump${focused ? ' on' : ''}" data-frame="${c.frame}">▶ ${focused ? 'Showing' : 'Show'} this moment · ${fmtMoment(a.t[c.frame])}${a.phase[c.frame] ? ` · ${esc(a.phase[c.frame])}` : ''}</button></p>
               </div>`
            : '';
          return `<li class="${known ? c.status : 'waiting'}${open ? ' open' : ''}" data-id="${c.id}"><div class="row"><span class="sq"></span><span>${esc(c.label)}</span><span class="st">${known ? c.display : 'waiting'}</span></div>${detail}</li>`;
        })
        .join('')
    : '');

  // Cue: the most recently settled check of this rep.
  const cue = $('cue');
  const focusedCheck = rep?.checks.find((c) => focus?.key === `c:${c.id}`);
  const settled = focusedCheck ? [focusedCheck] : rep ? rep.checks.filter((c) => c.at <= i).sort((x, y) => y.at - x.at || rank(x) - rank(y)) : [];
  if (settled.length) {
    const c = settled[0];
    cue.className = `cue ${c.status === 'pass' ? '' : c.status}`;
    cue.textContent = c.cue;
  } else {
    cue.className = 'cue idle';
    cue.textContent = rep ? 'Watching the setup…' : 'Waiting for a rep';
  }
}
const rank = (c: { status: string }) => ({ fail: 0, warn: 1, pass: 2 })[c.status as 'pass'] ?? 3;

/** "from above the knee · rep 2 of 3, movement 1 of 2" */
function subtitle(a: Analysis, rep: Analysis['reps'][number]): string {
  const m = rep.move;
  const from = m?.type === 'lift' && m.start !== 'floor' ? `from ${START_LABEL[m.start]} · ` : '';
  const c = a.composition;
  if (!c || c.moves.length === 1) return `${from}rep ${rep.index + 1} of ${a.reps.length}`;
  return `${from}${c.repeats > 1 ? `rep ${rep.group + 1} of ${c.repeats}, ` : ''}movement ${rep.slot + 1} of ${c.moves.length}`;
}

// Only touch the DOM when the markup changed, so links and taps keep working during playback.
const lastHTML = new WeakMap<HTMLElement, string>();
function setHTML(el: HTMLElement, html: string) {
  if (lastHTML.get(el) === html) return;
  lastHTML.set(el, html);
  el.innerHTML = html;
}
const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
function srcLink(id: SourceId, text?: string) {
  const s = SOURCES[id];
  return `<a href="${s.url}" target="_blank" rel="noopener" title="${esc(s.title)}">${esc(text ?? s.short)}</a>`;
}

// Tap a check to see why it matters, its limits and its sources.
let openCheck: string | null = null;
$('checks').addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('a')) return;
  const jump = (e.target as HTMLElement).closest<HTMLElement>('button.jump');
  const li = (e.target as HTMLElement).closest('li');
  if (jump && li?.dataset.id) return jumpTo(`c:${li.dataset.id}`, Number(jump.dataset.frame));
  if (!li?.dataset.id) return;
  openCheck = openCheck === li.dataset.id ? null : li.dataset.id;
  render(true);
});

// Tap a rep number to see the moment it was measured.
$('nums').addEventListener('click', (e) => {
  if (!A || (e.target as HTMLElement).closest('a')) return;
  const el = (e.target as HTMLElement).closest<HTMLElement>('.metric');
  const rep = A.reps[A.repOf[frameAt(video.currentTime)]];
  const m = rep?.metrics.find((x) => x.id === el?.dataset.id);
  if (m) jumpTo(`m:${m.id}`, m.frame ?? m.at);
});

let loopId = 0;
function startLoop() {
  cancelAnimationFrame(loopId);
  const tick = () => {
    render();
    loopId = requestAnimationFrame(tick);
  };
  tick();
}

// ---------------- controls ----------------
const playBtn = $<HTMLButtonElement>('play');
const togglePlay = () => (video.paused ? video.play() : video.pause());
playBtn.addEventListener('click', togglePlay);
video.addEventListener('click', togglePlay);
video.addEventListener('play', () => (playBtn.textContent = 'Pause'));
video.addEventListener('pause', () => (playBtn.textContent = 'Play'));
video.addEventListener('loadedmetadata', layout);
$<HTMLInputElement>('scrub').addEventListener('input', (e) => {
  video.currentTime = (Number((e.target as HTMLInputElement).value) / 1000) * video.duration;
});
document.querySelectorAll<HTMLButtonElement>('#rate button').forEach((b) =>
  b.addEventListener('click', () => {
    video.playbackRate = Number(b.dataset.r);
    document.querySelectorAll('#rate button').forEach((x) => x.classList.toggle('on', x === b));
  }),
);
// Tap or drag along the chart to scrub (vertical drags still scroll the card).
let chartDrag = false;
chart.addEventListener('pointerdown', (e) => {
  if (!A) return;
  chartDrag = true;
  chart.setPointerCapture(e.pointerId);
  video.pause();
  seekFrame(chartFrameAt(chart, A, e.clientX));
});
chart.addEventListener('pointermove', (e) => chartDrag && A && seekFrame(chartFrameAt(chart, A, e.clientX)));
for (const ev of ['pointerup', 'pointercancel'] as const) chart.addEventListener(ev, () => (chartDrag = false));

function step(d: number) {
  if (!A) return;
  video.pause();
  seekFrame(Math.max(0, Math.min(A.n - 1, frameAt(video.currentTime) + d)));
}
$('step-back').addEventListener('click', () => step(-1));
$('step-fwd').addEventListener('click', () => step(1));
addEventListener('keydown', (e) => {
  if (!A || screens.viewer.classList.contains('hidden')) return;
  if ((e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range') return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
    e.preventDefault();
    step(e.code === 'ArrowRight' ? 1 : -1);
  }
});
$('new').addEventListener('click', () => {
  video.pause();
  cancelAnimationFrame(loopId);
  A = null;
  fileInput.value = '';
  show('start');
});

// ---------------- export ----------------
function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const base = () => fileName.replace(/\.[^.]+$/, '') || 'lift';
$('export-json').addEventListener('click', () => {
  if (!A) return;
  const out = {
    file: fileName, lift: A.title, composition: A.composition, warnings: A.warnings, fps: A.fps, side: A.side, pxPerM: A.pxPerM,
    reps: A.reps.map((r) => ({
      rep: r.index + 1, lift: r.title, move: r.move, repeat: r.group + 1, movement: r.slot + 1, warnings: r.warnings, score: repScore(r),
      start: A!.t[r.start], end: A!.t[r.end],
      phases: Object.fromEntries(r.phases.map((p) => [p, A!.t[r.marks[p]]])),
      metrics: Object.fromEntries(r.metrics.map((m) => [m.id, { label: m.label, value: +m.value.toFixed(3), display: m.display }])),
      checks: r.checks.map(({ id, label, value, display, status, frame, cue, limit, basis, sources }) => ({
        id, label, value: +value.toFixed(3), display, status, measured_at_s: +A!.t[frame].toFixed(3), cue, limit, basis,
        sources: sources.map((s) => SOURCES[s].url),
      })),
    })),
  };
  download(`${base()}.analysis.json`, JSON.stringify(out, null, 2), 'application/json');
});
$('export-csv').addEventListener('click', () => {
  if (!A) return;
  const a = A;
  const head = 't,phase,rep,bar_floor_cm,hip_h_cm,hip_deg,bar_h_cm,bar_speed_ms,knee_deg,elbow_deg,torso_deg,forearm_deg,bar_fwd_cm,hip_fwd_mm';
  const rows = a.t.map((t, i) =>
    [t.toFixed(3), a.phase[i], a.repOf[i] + 1, (a.barFloor[i] * 100).toFixed(1), (a.hipH[i] * 100).toFixed(1), a.hipAng[i].toFixed(1), (a.barH[i] * 100).toFixed(1), a.speed[i].toFixed(3), a.knee[i].toFixed(1),
      a.elbow[i].toFixed(1), a.torso[i].toFixed(1), a.forearm[i].toFixed(1), (a.barFwd[i] * 100).toFixed(1), (a.hipFwd[i] * 1000).toFixed(0)].join(','),
  );
  download(`${base()}.frames.csv`, [head, ...rows].join('\n'), 'text/csv');
});
