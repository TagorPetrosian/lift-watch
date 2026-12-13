import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';

/** One landmark in video pixel coordinates. v = visibility (0..1). */
export interface LM {
  x: number;
  y: number;
  z: number;
  v: number;
}

export interface RawFrame {
  t: number;
  lm: LM[] | null;
}

export interface PoseTrack {
  fps: number;
  width: number;
  height: number;
  duration: number;
  frames: RawFrame[];
}

export type ModelSize = 'lite' | 'full' | 'heavy';

const BASE = import.meta.env.BASE_URL;

/** Uncompressed model sizes, for download progress (the server gzips, so Content-Length is not the real size). */
export const MODEL_BYTES: Record<ModelSize, number> = { lite: 5_777_746, full: 9_398_198, heavy: 30_664_242 };
// Bump when the model files change, so devices drop the old copies.
const MODEL_CACHE = 'liftwatch-models-v1';

export interface ModelStatus {
  state: 'idle' | 'downloading' | 'starting' | 'ready' | 'error';
  loaded: number;
  total: number;
  fromCache: boolean;
}
const status = {} as Record<ModelSize, ModelStatus>;
export const modelStatus = (m: ModelSize): ModelStatus => status[m] ?? { state: 'idle', loaded: 0, total: MODEL_BYTES[m], fromCache: false };

/** Model bytes from Cache Storage if this device has them, otherwise downloaded (with progress) and stored. */
async function modelBytes(model: ModelSize, st: ModelStatus): Promise<Uint8Array> {
  const url = `${BASE}models/pose_landmarker_${model}.task`;
  // Cache Storage only exists on https and localhost.
  const cache = 'caches' in self ? await caches.open(MODEL_CACHE).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) {
    st.fromCache = true;
    const buf = new Uint8Array(await hit.arrayBuffer());
    st.loaded = buf.length;
    return buf;
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Could not download the pose model (${res.status})`);
  const chunks: Uint8Array[] = [];
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    st.loaded += value.length;
  }
  const buf = new Uint8Array(st.loaded);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  cache?.put(url, new Response(buf, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {});
  return buf;
}

let fileset: ReturnType<typeof FilesetResolver.forVisionTasks> | null = null;
const landmarkers = new Map<ModelSize, Promise<PoseLandmarker>>();

/**
 * Starts loading a model (download + wasm + graph setup) and keeps it for the session.
 * Safe to call repeatedly: later calls return the same promise.
 */
export function loadModel(model: ModelSize): Promise<PoseLandmarker> {
  const existing = landmarkers.get(model);
  if (existing) return existing;
  const st: ModelStatus = (status[model] = { state: 'downloading', loaded: 0, total: MODEL_BYTES[model], fromCache: false });
  fileset ??= FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
  const p = (async () => {
    const [fs, bytes] = await Promise.all([fileset!, modelBytes(model, st)]);
    st.state = 'starting';
    const make = (delegate: 'GPU' | 'CPU') =>
      PoseLandmarker.createFromOptions(fs, {
        baseOptions: { modelAssetBuffer: bytes, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    let lm: PoseLandmarker;
    try {
      lm = await make('GPU');
    } catch (e) {
      console.warn('GPU delegate unavailable, falling back to CPU', e);
      lm = await make('CPU');
    }
    st.state = 'ready';
    return lm;
  })();
  p.catch(() => {
    st.state = 'error';
    landmarkers.delete(model);
    fileset = null;
  });
  landmarkers.set(model, p);
  return p;
}

// VIDEO mode needs strictly increasing timestamps for the life of a landmarker, across videos.
let lastTimestamp = 0;

function once(el: EventTarget, ev: string, timeoutMs = 0): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: number | undefined;
    const done = () => {
      el.removeEventListener(ev, done);
      el.removeEventListener('error', fail);
      if (timer) clearTimeout(timer);
      resolve();
    };
    const fail = () => {
      el.removeEventListener(ev, done);
      el.removeEventListener('error', fail);
      reject(new Error(`video error while waiting for ${ev}`));
    };
    el.addEventListener(ev, done);
    el.addEventListener('error', fail);
    if (timeoutMs) timer = window.setTimeout(done, timeoutMs);
  });
}

async function seek(video: HTMLVideoElement, t: number) {
  const p = once(video, 'seeked', 2000);
  video.currentTime = t;
  await p;
}

export interface ExtractOptions {
  fps: number;
  model: ModelSize;
  onProgress?: (done: number, total: number, preview: HTMLCanvasElement, lm: LM[] | null) => void;
  signal?: AbortSignal;
}

/** Steps through the video frame by frame and runs pose estimation on each one. */
export async function extractPose(url: string, opts: ExtractOptions): Promise<PoseTrack> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;
  await once(video, 'loadeddata');

  const W = video.videoWidth;
  const H = video.videoHeight;
  const duration = video.duration;
  if (!W || !H || !isFinite(duration)) throw new Error('Could not read video dimensions/duration');

  // Detection is done on a downscaled copy; landmarks are normalized so we map back to full res.
  const maxDim = 1280;
  const k = Math.min(1, maxDim / Math.max(W, H));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * k);
  canvas.height = Math.round(H * k);
  const ctx = canvas.getContext('2d')!;

  // Cancel works during the download too; the download itself carries on for next time.
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(new DOMException('Aborted', 'AbortError'));
    if (opts.signal?.aborted) fail();
    opts.signal?.addEventListener('abort', fail, { once: true });
  });
  aborted.catch(() => {});
  const landmarker = await Promise.race([loadModel(opts.model), aborted]);
  // Reset tracking so the previous video's last pose doesn't seed this one.
  await landmarker.setOptions({ runningMode: 'VIDEO' });
  const tsBase = lastTimestamp + 1000;
  const total = Math.max(1, Math.floor(duration * opts.fps));
  const frames: RawFrame[] = [];
  try {
    for (let i = 0; i < total; i++) {
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const t = i / opts.fps;
      await seek(video, t);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      lastTimestamp = tsBase + Math.round(t * 1000);
      const res = landmarker.detectForVideo(canvas, lastTimestamp);
      const pose = res.landmarks[0];
      const lm = pose
        ? pose.map((p) => ({ x: p.x * W, y: p.y * H, z: p.z, v: p.visibility ?? 1 }))
        : null;
      frames.push({ t, lm });
      opts.onProgress?.(i + 1, total, canvas, pose ? pose.map((p) => ({ x: p.x * canvas.width, y: p.y * canvas.height, z: 0, v: p.visibility ?? 1 })) : null);
      // Yield so the UI can repaint.
      if (i % 3 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    // The landmarker stays loaded for the next video.
    video.removeAttribute('src');
    video.load();
  }
  return { fps: opts.fps, width: W, height: H, duration, frames };
}
