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

async function createLandmarker(model: ModelSize): Promise<PoseLandmarker> {
  const fileset = await FilesetResolver.forVisionTasks(`${BASE}mediapipe/wasm`);
  const make = (delegate: 'GPU' | 'CPU') =>
    PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${BASE}models/pose_landmarker_${model}.task`, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  try {
    return await make('GPU');
  } catch (e) {
    console.warn('GPU delegate unavailable, falling back to CPU', e);
    return make('CPU');
  }
}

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

  const landmarker = await createLandmarker(opts.model);
  const total = Math.max(1, Math.floor(duration * opts.fps));
  const frames: RawFrame[] = [];
  try {
    for (let i = 0; i < total; i++) {
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const t = i / opts.fps;
      await seek(video, t);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const res = landmarker.detectForVideo(canvas, Math.round(t * 1000) + 1);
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
    landmarker.close();
    video.removeAttribute('src');
    video.load();
  }
  return { fps: opts.fps, width: W, height: H, duration, frames };
}
