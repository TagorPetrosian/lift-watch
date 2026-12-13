// One-time setup: copies the MediaPipe WASM runtime into public/ and downloads
// the pose models, so the app runs fully offline afterwards.
import { cpSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const wasmDst = join(root, 'public/mediapipe/wasm');
const modelDir = join(root, 'public/models');

if (existsSync(wasmSrc)) {
  mkdirSync(wasmDst, { recursive: true });
  cpSync(wasmSrc, wasmDst, { recursive: true });
  console.log('[setup] copied MediaPipe wasm -> public/mediapipe/wasm');
} else {
  console.warn('[setup] @mediapipe/tasks-vision not installed yet; run `npm run setup` after install');
}

const models = (process.env.LIFTWATCH_MODELS ?? 'lite,full,heavy').split(',').map((s) => s.trim());
mkdirSync(modelDir, { recursive: true });
for (const m of models) {
  const file = join(modelDir, `pose_landmarker_${m}.task`);
  if (existsSync(file) && statSync(file).size > 1_000_000) continue;
  const url = `https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_${m}/float16/latest/pose_landmarker_${m}.task`;
  process.stdout.write(`[setup] downloading pose_landmarker_${m}.task ... `);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buf);
    console.log(`${(buf.length / 1e6).toFixed(1)} MB`);
  } catch (e) {
    console.log(`failed (${e.message}). Re-run \`npm run setup\` when online.`);
  }
}
