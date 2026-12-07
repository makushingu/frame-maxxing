// Reading media through ffprobe / ffmpeg (stream facts, small raw frames, mono PCM) and the small statistics that
// qa, study, sync, cut and captions run on them.
import { existsSync } from 'node:fs';
import { FmError, lastLine, run } from './project.js';

export const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
// Mean absolute difference of two equal-length frames.
export const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

// The first video stream's size and frame rate, the duration (0 when unknown) and whether there is sound.
export function probe(file) {
  if (!existsSync(file)) throw new FmError(`no such file ${file}`);
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,r_frame_rate,avg_frame_rate,width,height:format=duration', '-of', 'json', file]);
  if (r.error?.code === 'ENOENT') throw new FmError('ffprobe not found — install FFmpeg (see `fm doctor`)');
  if (r.status !== 0) throw new FmError(`cannot read ${file}: ${lastLine(r.stderr)}`);
  const j = JSON.parse(r.stdout), v = j.streams.find((s) => s.codec_type === 'video');
  if (!v) throw new FmError(`${file} has no video stream`);
  const rate = (x) => { const [n, d] = String(x).split('/').map(Number); return n && d ? n / d : 0; };
  return { file, width: v.width, height: v.height, fps: rate(v.r_frame_rate) || rate(v.avg_frame_rate) || 30, duration: Number(j.format.duration) || 0, audio: j.streams.some((s) => s.codec_type === 'audio') };
}

// Raw frames of `bytes` each through the filter chain `vf` (which sets the size and pixel format).
export function frames(file, vf, bytes) {
  const r = run('ffmpeg', ['-v', 'error', '-i', file, '-vf', vf, '-f', 'rawvideo', '-'], `ffmpeg could not decode ${file}`, { encoding: 'buffer' });
  const out = [];
  for (let i = 0; i + bytes <= r.stdout.length; i += bytes) out.push(r.stdout.subarray(i, i + bytes));
  if (!out.length) throw new FmError(`no frame could be decoded from ${file}`);
  return out;
}

// Mono float PCM of the first audio stream (pre: input options, e.g. -ignore_editlist 1; secs: only the start).
export function pcm(file, { rate = 48000, pre = [], secs = 0 } = {}) {
  const r = run('ffmpeg', ['-v', 'error', ...pre, '-i', file, ...(secs ? ['-t', String(secs)] : []), '-map', '0:a:0', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], `could not decode the sound of ${file}`, { encoding: 'buffer' });
  const n = r.stdout.length >> 2;
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + n * 4));
}

// Level (dB of the mean square, + eps) of each whole window of `win` samples.
export function levels(x, win, eps = 1e-12) {
  const n = Math.floor(x.length / win), lv = new Float64Array(n);
  for (let k = 0; k < n; k++) { let a = 0; for (let i = k * win; i < (k + 1) * win; i++) a += x[i] * x[i]; lv[k] = 10 * Math.log10(a / win + eps); }
  return lv;
}
