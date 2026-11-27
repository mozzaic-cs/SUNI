// SUNI wake word — the listening itself, in a Worker so the page never pays.
//
// openWakeWord's streaming pipeline, step for step (openwakeword/utils.py
// AudioFeatures._streaming_features and model.py Model.predict), so a model
// that passed on the Python side scores the same here. Every 80 ms frame of
// 16 kHz audio, in int16 scale (NOT -1..1, the melspectrogram model expects
// raw sample values):
//   1. melspectrogram over the last 1760 samples (1280 new + 480 context),
//      transformed x/10 + 2, appended to a 76-row buffer that starts as ones;
//   2. one embedding over the last 76 mel rows, appended to a 16-row buffer
//      that starts with embeddings of random noise;
//   3. the wake-word model over the last 16 embeddings -> a score 0..1.
// The first 5 scores after start are zeroed, as Model.predict does.
//
// The audio never leaves the device: nothing here talks to the network after
// the three model files are fetched.
'use strict';
importScripts('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.min.js');
const ORT = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
ort.env.wasm.wasmPaths = ORT;   // a Worker cannot tell ort where it was loaded from
ort.env.wasm.numThreads = 1;

const FRAME = 1280, CONTEXT = 480, MEL_ROWS = 76, MEL_BINS = 32, EMB_ROWS = 16, EMB_DIM = 96;
const REFRACTORY = 25;     // frames (2 s): one wake per utterance
const RESUME_GRACE = 16;   // frames: features still hold the audio from the pause

let mel = null, emb = null, word = null;
let raw, melBuf, embBuf, frames, cooldown;
let threshold = 0.5, paused = false;
let busyMs = 0, statFrames = 0, statPeak = 0;

async function session(src) {                    // a URL, or the model's bytes
  return ort.InferenceSession.create(typeof src === 'string' ? src : new Uint8Array(src),
                                     { executionProviders: ['wasm'] });
}

async function runMel(samples) {
  const out = await mel.run({ [mel.inputNames[0]]: new ort.Tensor('float32', samples, [1, samples.length]) });
  const d = out[mel.outputNames[0]].data;           // [time, 1, frames, 32]
  const m = new Float32Array(d.length);
  for (let i = 0; i < d.length; i++) m[i] = d[i] / 10 + 2;
  return m;                                          // rows of 32
}

async function runEmb(rows76) {
  const out = await emb.run({ [emb.inputNames[0]]: new ort.Tensor('float32', rows76, [1, MEL_ROWS, MEL_BINS, 1]) });
  return out[emb.outputNames[0]].data;               // 96
}

function pushRows(buf, rows, width) {                // keep the newest rows
  const n = rows.length;
  if (n >= buf.length) { buf.set(rows.subarray(n - buf.length)); return; }
  buf.copyWithin(0, n);
  buf.set(rows, buf.length - n);
}

async function reset() {
  raw = new Float32Array(FRAME + CONTEXT);
  melBuf = new Float32Array(MEL_ROWS * MEL_BINS).fill(1);
  embBuf = new Float32Array(EMB_ROWS * EMB_DIM);
  // Python fills its feature buffer with embeddings of 4 s of random noise.
  const noise = new Float32Array(16000 * 4);
  for (let i = 0; i < noise.length; i++) noise[i] = Math.floor(Math.random() * 2000) - 1000;
  const m = await runMel(noise);
  const nRows = m.length / MEL_BINS;
  const embs = [];
  for (let i = 0; i + MEL_ROWS <= nRows; i += 8) embs.push(await runEmb(m.slice(i * MEL_BINS, (i + MEL_ROWS) * MEL_BINS)));
  for (const e of embs.slice(-EMB_ROWS)) pushRows(embBuf, e, EMB_DIM);
  frames = 0;
  cooldown = 0;
}

async function frame(chunk) {                        // chunk: Float32Array(1280), int16 scale
  raw.copyWithin(0, FRAME);
  raw.set(chunk, CONTEXT);
  pushRows(melBuf, await runMel(raw), MEL_BINS);
  pushRows(embBuf, await runEmb(melBuf), EMB_DIM);
  const out = await word.run({ [word.inputNames[0]]: new ort.Tensor('float32', embBuf, [1, EMB_ROWS, EMB_DIM]) });
  frames++;
  return frames <= 5 ? 0 : out[word.outputNames[0]].data[0];
}

// Live audio: frames arrive on a port straight from the AudioWorklet. They are
// handled one at a time; if the box falls behind, old audio is dropped rather
// than queued for ever.
let queue = [], working = false;
async function drain() {
  if (working) return;
  working = true;
  while (queue.length) {
    if (queue.length > 12) queue = queue.slice(-12);
    const chunk = queue.shift();
    const t0 = performance.now();
    let s = 0;
    try { s = await frame(chunk); } catch (e) { postMessage({ type: 'error', message: String(e) }); }
    busyMs += performance.now() - t0;
    statFrames++;
    if (s > statPeak) statPeak = s;
    if (cooldown > 0) cooldown--;
    else if (!paused && s >= threshold) {
      cooldown = REFRACTORY;
      postMessage({ type: 'wake', score: s });
    }
    if (statFrames >= 125) {                         // every ~10 s of audio
      postMessage({ type: 'stats', busyMs, frames: statFrames, peak: statPeak });
      busyMs = 0; statFrames = 0; statPeak = 0;
    }
  }
  working = false;
}

onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.type === 'init') {
      threshold = m.threshold || threshold;
      [mel, emb, word] = await Promise.all([session(m.models.mel), session(m.models.emb), session(m.models.word)]);
      await reset();
      if (m.port) m.port.onmessage = (ev) => { queue.push(ev.data); drain(); };
      postMessage({ type: 'ready' });
    } else if (m.type === 'pause') {
      if (paused && !m.on) cooldown = Math.max(cooldown, RESUME_GRACE);
      paused = !!m.on;
    } else if (m.type === 'threshold') {
      threshold = m.value;
    } else if (m.type === 'score-clip') {
      // Test hook: every score for a whole clip, from a fresh start.
      await reset();
      const x = m.samples, scores = [];
      for (let i = 0; i + FRAME <= x.length; i += FRAME) scores.push(await frame(x.slice(i, i + FRAME)));
      postMessage({ type: 'scores', id: m.id, scores });
    }
  } catch (err) {
    postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
