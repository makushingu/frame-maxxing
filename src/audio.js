// The film's sound track: whatever the composition declares as audio, put under the picture with as little
// processing as possible. One track that starts at 0 is wrapped as it is — no filter touches it, so the
// film is exactly as loud as the file (a mix filter that averages its inputs would make it quieter).
// Several tracks are placed with adelay/atrim/volume and summed without normalising.
import { spawn, spawnSync } from 'node:child_process';
import { FmError } from './project.js';

const ff = (args) => spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
const r3 = (n) => Math.round(n * 1000) / 1000;

// Integrated loudness (LUFS), loudness range (LU) and true peak (dBTP) from what ebur128=peak=true prints at the end.
export function ebur128(log) {
  const i = (log || '').lastIndexOf('Summary:');
  if (i < 0) return null;
  const tail = log.slice(i), num = (re) => { const v = re.exec(tail)?.[1]; return v == null ? null : v === '-inf' ? -Infinity : Number(v); };
  const lufs = num(/\bI:\s+(-?[\d.]+|-inf)\s+LUFS/);
  return lufs == null || lufs === -Infinity ? null : { lufs, lra: num(/LRA:\s+(-?[\d.]+)\s+LU\b/), peak: num(/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/) };
}

// The first audio stream's loudness; null when there is none (or it is silent).
export function loudness(file) {
  if (!hasAudio(file)) return null;
  const r = spawnSync('ffmpeg', ['-nostats', '-hide_banner', '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new FmError(`could not measure the loudness of ${file}: ${(r.stderr || '').trim().split('\n').pop()}`);
  return ebur128(r.stderr);
}

export const hasAudio = (file) => (spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout || '').trim() === 'audio';

const amixNormalizes = () => /normalize/.test(spawnSync('ffmpeg', ['-hide_banner', '-h', 'filter=amix'], { encoding: 'utf8' }).stdout || '');

// How ffmpeg reads the tracks: the inputs and either the one stream as it is (mode 'direct') or a filter graph that
// places and sums them (mode 'mix'). `first` is the input index of the first track.
// tracks: [{ file, start, duration, mediaStart, rate, volume }] (seconds; duration may be Infinity)
function placeTracks(tracks, duration, first) {
  const plain = (t) => t.start === 0 && !t.mediaStart && (t.rate || 1) === 1 && (t.volume ?? 1) === 1;
  const limit = (t) => (Number.isFinite(t.duration) ? Math.min(t.duration, duration) : duration);
  const inputs = tracks.flatMap((t) => ['-i', t.file]);
  if (tracks.length === 1 && plain(tracks[0])) return { mode: 'direct', inputs, map: ['-map', `${first}:a:0`], length: r3(limit(tracks[0])) };
  const parts = tracks.map((t, i) => {
    const f = [];
    const rate = t.rate || 1;
    f.push(`atrim=start=${r3(t.mediaStart || 0)}${Number.isFinite(t.duration) ? `:end=${r3((t.mediaStart || 0) + t.duration * rate)}` : ''}`, 'asetpts=PTS-STARTPTS');
    if (rate !== 1) f.push(`atempo=${rate}`);
    if ((t.volume ?? 1) !== 1) f.push(`volume=${t.volume}`);
    if (t.start > 0) f.push(`adelay=${Math.round(t.start * 1000)}:all=1`);
    return `[${i + first}:a:0]${f.join(',')}[a${i}]`;
  });
  const n = tracks.length;
  const sum = amixNormalizes() ? `amix=inputs=${n}:duration=longest:dropout_transition=0:normalize=0` : `amix=inputs=${n}:duration=longest:dropout_transition=0,volume=${n}`;
  const graph = `${parts.join(';')};${tracks.map((_, i) => `[a${i}]`).join('')}${sum},alimiter=limit=0.98[aout]`;
  return { mode: 'mix', inputs, map: ['-filter_complex', graph, '-map', '[aout]'], length: r3(duration) };
}

// Writes `out` (video stream copied from `video`) and returns { mode: 'direct' | 'mix' | 'none', tracks }.
export function muxAudio(video, tracks, out, { duration, bitrate = '256k' } = {}) {
  tracks = tracks.filter((t) => t.file);
  if (!tracks.length) {
    const r = ff(['-i', video, '-map', '0:v', '-c:v', 'copy', '-t', String(duration), out]);
    if (r.status !== 0) throw new FmError(`could not finish the video: ${r.stderr.trim().split('\n').pop()}`);
    return { mode: 'none', tracks: 0 };
  }
  const t = placeTracks(tracks, duration, 1);
  const r = ff(['-i', video, ...t.inputs, '-map', '0:v', ...t.map, '-c:v', 'copy', '-c:a', 'aac', '-b:a', bitrate, '-ar', '48000', '-t', String(t.length), out]);
  if (r.status !== 0) throw new FmError(`could not put the sound under the picture: ${r.stderr.trim().split('\n').pop()}`);
  return { mode: t.mode, tracks: tracks.length };
}

// The sound track on its own, encoded while the picture is still rendering (the renderer then only copies streams).
// codec: ffmpeg audio codec arguments for the target container. Resolves to { mode, tracks } ('none' writes nothing).
export function encodeAudio(tracks, out, { duration, codec = ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000'], signal } = {}) {
  tracks = tracks.filter((t) => t.file);
  if (!tracks.length) return Promise.resolve({ mode: 'none', tracks: 0 });
  const t = placeTracks(tracks, duration, 0);
  return new Promise((ok, fail) => {
    const child = spawn('ffmpeg', ['-v', 'error', '-y', ...t.inputs, ...t.map, '-vn', ...codec, '-t', String(t.length), out], { stdio: ['ignore', 'ignore', 'pipe'], signal, killSignal: 'SIGKILL' });
    let err = '';
    child.stderr.on('data', (b) => { err += b; });
    child.on('error', (e) => fail(new FmError(`could not start ffmpeg: ${e.message}`)));
    child.on('close', (code) => (code === 0 ? ok({ mode: t.mode, tracks: tracks.length }) : fail(new FmError(`could not encode the sound: ${err.trim().split('\n').pop()}`))));
  });
}

// After the mux: a single wrapped file must come out as loud as it went in (AAC moves it by hundredths of a dB).
export function checkLoudness(out, sources, { tolerance = 0.5 } = {}) {
  const got = loudness(out);
  const want = sources.length === 1 ? loudness(sources[0]) : null;
  const res = { lufs: got?.lufs ?? null, peak: got?.peak ?? null, source: want?.lufs ?? null };
  if (got && want && Math.abs(got.lufs - want.lufs) > tolerance) {
    throw new FmError(`the film's sound is ${got.lufs.toFixed(1)} LUFS but its source is ${want.lufs.toFixed(1)} LUFS (more than ${tolerance} LU apart)`);
  }
  return res;
}
