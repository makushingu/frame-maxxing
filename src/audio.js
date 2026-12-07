// The film's sound track: one track from 0 is wrapped as it is (the film is exactly as loud as the file); several are
// placed with atrim/adelay/volume and summed without normalising.
import { rmSync } from 'node:fs';
import { FmError, run, runAsync } from './project.js';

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
  return ebur128(run('ffmpeg', ['-nostats', '-hide_banner', '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-'], `could not measure the loudness of ${file}`).stderr);
}

export const hasAudio = (file) => (run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', file]).stdout || '').trim() === 'audio';

const amixNormalizes = () => /normalize/.test(run('ffmpeg', ['-hide_banner', '-h', 'filter=amix']).stdout || '');

// How ffmpeg reads the tracks: the inputs and either the one stream as it is (mode 'direct') or a filter graph that
// places and sums them (mode 'mix'). `first` is the input index of the first track.
// tracks: [{ file, start, duration, mediaStart, rate, volume }] (seconds; duration may be Infinity)
// master: leave the sum unlimited (float) for the master stage, and never wrap a lone file as it is.
function placeTracks(tracks, duration, first, { master = false } = {}) {
  const plain = (t) => t.start === 0 && !t.mediaStart && (t.rate || 1) === 1 && (t.volume ?? 1) === 1;
  const limit = (t) => (Number.isFinite(t.duration) ? Math.min(t.duration, duration) : duration);
  const inputs = tracks.flatMap((t) => ['-i', t.file]);
  if (!master && tracks.length === 1 && plain(tracks[0])) return { mode: 'direct', inputs, map: ['-map', `${first}:a:0`], length: r3(limit(tracks[0])) };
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
  const graph = `${parts.join(';')};${tracks.map((_, i) => `[a${i}]`).join('')}${sum}${master ? '' : ',alimiter=limit=0.98'}[aout]`;
  return { mode: 'mix', inputs, map: ['-filter_complex', graph, '-map', '[aout]'], length: r3(duration) };
}

// The sound track on its own, encoded while the picture is still rendering (the renderer then only copies streams).
// codec: ffmpeg audio codec arguments for the target container. Resolves to { mode, tracks } ('none' writes nothing).
// master { lufs, peak }: the sum is levelled to that loudness under that true peak (a narrated film: the voice and the
// bed are written apart, so only their sum can be set to the delivery level); without it the tracks are summed as they are.
export async function encodeAudio(tracks, out, { duration, codec = ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000'], signal, master = null } = {}) {
  tracks = tracks.filter((t) => t.file);
  if (!tracks.length) return { mode: 'none', tracks: 0 };
  const t = placeTracks(tracks, duration, 0, { master: !!master });
  if (!master) {
    await runAsync('ffmpeg', ['-v', 'error', '-y', ...t.inputs, ...t.map, '-vn', ...codec, '-t', String(t.length), out], 'could not encode the sound', { signal, killSignal: 'SIGKILL' });
    return { mode: t.mode, tracks: tracks.length };
  }
  const sum = `${out}.sum.wav`;
  try {
    await runAsync('ffmpeg', ['-v', 'error', '-y', ...t.inputs, ...t.map, '-vn', '-c:a', 'pcm_f32le', '-ar', '48000', '-t', String(t.length), sum], 'could not mix the sound', { signal, killSignal: 'SIGKILL' });
    const r = await level(sum, out, { ...master, codec, signal });
    return { mode: 'master', tracks: tracks.length, master: r };
  } finally { rmSync(sum, { force: true }); }
}

// `input` levelled to `lufs` (integrated) with its true peak at most `peak` dBTP, written to `out` with `codec`: a gain,
// optional filters (`pre`, e.g. a compressor), then a look-ahead limiter (delay compensated: nothing moves in time).
// Each pass measures what was written and corrects the gain (secant steps: the limiter takes more loudness away the
// harder it is driven) and the ceiling (the limiter and the encoder let a little true peak through); up to 8 passes,
// within 0.2 LU of the target and 0.1 dB under the peak.
export async function level(input, out, { lufs = -14, peak = -1, pre = [], codec = ['-c:a', 'pcm_s16le', '-ar', '48000'], signal } = {}) {
  const src = loudness(input);
  if (!src) throw new FmError(`${input} is silent: nothing to level`);
  let gain = lufs - src.lufs, ceiling = peak - 0.5, got = null, passes = 0, prev = null;
  while (passes < 8) {
    passes++;
    const chain = [`volume=${gain.toFixed(2)}dB`, ...pre, `alimiter=limit=${Math.max(0.0625, 10 ** (ceiling / 20)).toFixed(5)}:attack=5:release=60:level=0:latency=1`];
    await runAsync('ffmpeg', ['-v', 'error', '-y', '-i', input, '-vn', '-af', chain.join(','), ...codec, out], 'could not level the sound', { signal, killSignal: 'SIGKILL' });
    got = loudness(out);
    if (!got) throw new FmError(`levelling ${input} left it silent`);
    const hot = got.peak > peak - 0.1;
    if (Math.abs(got.lufs - lufs) <= 0.2 && !hot) break;
    if (hot) { ceiling -= got.peak - (peak - 0.3); prev = null; } // a new ceiling: the gain curve changed, start the secant again
    const slope = prev && Math.abs(gain - prev.gain) > 0.05 ? (got.lufs - prev.lufs) / (gain - prev.gain) : 1;
    prev = { gain, lufs: got.lufs };
    gain += Math.max(-12, Math.min(12, (lufs - got.lufs) / Math.max(0.1, Math.min(1, slope))));
  }
  return { lufs: got.lufs, peak: got.peak, source: src.lufs, gain: r3(gain), ceiling: r3(ceiling), passes };
}

// The planned mix of `tracks` (as encodeAudio places them, before any master), mono float PCM: what a render of them
// should sound like, for fm qa to hold the file against.
export function mixPcm(tracks, duration, { secs = 0, rate = 48000 } = {}) {
  const t = placeTracks(tracks.filter((x) => x.file), duration, 0, { master: true });
  const r = run('ffmpeg', ['-v', 'error', ...t.inputs, ...t.map, '-vn', '-t', String(secs ? Math.min(secs, t.length) : t.length), '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], 'could not mix the planned sound', { encoding: 'buffer' });
  const n = r.stdout.length >> 2;
  return new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + n * 4));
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
