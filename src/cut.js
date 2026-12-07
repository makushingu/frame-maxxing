// fm cut — editing real footage: drop silences, filler words or ranges, reframe for a platform. One ffmpeg pass;
// next to the output an EDL and a timemap.json (old time → new time) so captions and markers can follow the cut.
import { existsSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FmError, readJson, run, runAsync } from './project.js';

export const PRESETS = readJson(join(dirname(fileURLToPath(import.meta.url)), 'cut-presets.json'));
export const FILLERS = 'um,uh,uhm,umm,erm,er,hmm,mm,euh,heu,bah,hum';
const XF = 0.005; // half of the ~10 ms audio crossfade at each join
const MIN_SEG = 0.04; // shorter kept pieces are dropped (no 1-frame flashes)
const r3 = (n) => Math.round(n * 1000) / 1000;

export function probe(file) {
  if (!existsSync(file)) throw new FmError(`no such file ${file}`);
  const r = run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration', '-of', 'json', file]);
  if (r.error?.code === 'ENOENT') throw new FmError('ffprobe not found — install FFmpeg (see `fm doctor`)');
  if (r.status !== 0) throw new FmError(`cannot read ${file}: ${(r.stderr || '').trim().split('\n').pop()}`);
  const j = JSON.parse(r.stdout), v = j.streams.find((s) => s.codec_type === 'video');
  if (!v) throw new FmError(`${file} has no video stream`);
  const [n, d] = String(v.r_frame_rate).split('/').map(Number);
  return { file, width: v.width, height: v.height, fps: n && d ? n / d : 30, duration: Number(j.format.duration) || 0, audio: j.streams.some((s) => s.codec_type === 'audio') };
}

// --- time ranges ([[from, to]] in seconds, sorted, disjoint) ---

export const parseTime = (s) => String(s).trim().split(':').reduce((a, x) => a * 60 + Number(x), 0);

export function parseRanges(text, duration) {
  return String(text).split(',').filter((x) => x.trim()).map((part) => {
    const m = /^\s*([\d:.]*)\s*-\s*([\d:.]*)\s*$/.exec(part);
    const a = m && (m[1] ? parseTime(m[1]) : 0), b = m && (m[2] ? parseTime(m[2]) : duration);
    if (!m || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) throw new FmError(`bad range "${part.trim()}" — write from-to in seconds or m:ss, e.g. "0-3.2,1:05-1:09.5"`);
    return [a, b];
  });
}

// Clamp to [0, duration], sort, and merge pieces that overlap or are less than `gap` apart.
export function tidy(ranges, duration, gap = 0) {
  const out = [];
  for (const [a, b] of ranges.map(([a, b]) => [Math.max(0, a), Math.min(duration, b)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a - last[1] <= gap) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

export const complement = (ranges, duration) => {
  const out = [];
  let t = 0;
  for (const [a, b] of tidy(ranges, duration)) { if (a > t) out.push([t, a]); t = b; }
  if (t < duration) out.push([t, duration]);
  return out;
};

// Snap to the frame grid so every video piece holds a whole number of frames and the sound never drifts from it.
const snap = (ranges, fps) => ranges.map(([a, b]) => [Math.round(a * fps) / fps, Math.round(b * fps) / fps]).filter(([a, b]) => b - a >= MIN_SEG);

// --- what to keep ---

// Speech = 10 ms windows whose RMS (mono PCM decoded by ffmpeg) is above `db` dBFS. Silences shorter than `min` stay,
// each speech run gets `pad` seconds on both sides. Returns the keep-list and the noise floor (10th percentile).
export function speech(file, { min = 0.4, pad = 0.08, db = -35, duration }) {
  const rate = 16000, win = 160;
  const r = run('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(rate), '-f', 's16le', '-'], `ffmpeg could not decode the sound of ${file}`, { encoding: 'buffer' });
  const pcm = r.stdout, n = Math.floor(pcm.length / 2 / win), level = new Float32Array(n);
  for (let w = 0; w < n; w++) {
    let s = 0;
    for (let i = 0, o = w * win * 2; i < win; i++, o += 2) { const v = pcm.readInt16LE(o) / 32768; s += v * v; }
    level[w] = 10 * Math.log10(s / win + 1e-12);
  }
  const runs = [];
  for (let w = 0, start = -1; w <= n; w++) {
    const loud = w < n && level[w] > db;
    if (loud && start < 0) start = w;
    else if (!loud && start >= 0) { if (w - start >= 2) runs.push([start * win / rate, w * win / rate]); start = -1; } // a lone 10 ms click is not speech
  }
  const keep = tidy(tidy(runs, duration, min).map(([a, b]) => [a - pad, b + pad]), duration, 0.05);
  const floor = n ? r3([...level].sort((a, b) => a - b)[Math.floor(n * 0.1)]) : null;
  return { keep, floor };
}

// Word timings as people have them: [{w,s,e}], {words:[{word,start,end}]}, Whisper {segments:[{words}]},
// whisper.cpp {transcription:[{text, offsets:{from,to} ms}]} (one word per entry with `-ml 1`).
export function readWords(file) {
  const j = readJson(file);
  const list = Array.isArray(j) ? j : j.words || j.segments?.flatMap((s) => s.words || []) || j.transcription || [];
  const words = list.map((x) => ({
    w: String(x.w ?? x.word ?? x.text ?? '').trim(),
    s: Number(x.s ?? x.start ?? (x.offsets && x.offsets.from / 1000)),
    e: Number(x.e ?? x.end ?? (x.offsets && x.offsets.to / 1000)),
  })).filter((x) => x.w && Number.isFinite(x.s) && Number.isFinite(x.e) && x.e >= x.s);
  if (!words.length) throw new FmError(`${file} holds no word timings — expected [{w,s,e}], {words:[{word,start,end}]} or a whisper JSON`);
  return words.sort((a, b) => a.s - b.s);
}

const norm = (w) => w.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}' ]+/gu, '').trim();

// Ranges to drop: every match of a phrase from `drop`, plus the pause after it up to `pad` before the next word.
export function fillerRanges(words, drop = FILLERS, pad = 0.05) {
  const phrases = String(drop).split(',').map((p) => norm(p).split(/\s+/).filter(Boolean)).filter((p) => p.length);
  const ws = words.map((x) => norm(x.w)), out = [], found = [];
  for (let i = 0; i < ws.length; i++) {
    const p = phrases.find((ph) => ph.every((t, k) => ws[i + k] === t));
    if (!p) continue;
    const last = words[i + p.length - 1], next = words[i + p.length];
    out.push([words[i].s, Math.max(last.e, next ? next.s - pad : last.e)]);
    found.push(words.slice(i, i + p.length).map((x) => x.w).join(' '));
    i += p.length - 1;
  }
  return { ranges: out, found };
}

// --- old time → new time ---

export function timemap(keep, source, sourceDuration) {
  let at = 0;
  const segments = keep.map(([from, to]) => { const s = { from: r3(from), to: r3(to), at: r3(at) }; at += to - from; return s; });
  return { version: 1, source, sourceDuration: r3(sourceDuration), duration: r3(at), segments };
}

// New time of old time t; a time inside a removed range lands on the join that replaced it; null past the end.
export function remap(t, map) {
  const segs = Array.isArray(map) ? map : map.segments;
  for (const s of segs) {
    if (t < s.from) return s.at;
    if (t <= s.to) return r3(s.at + t - s.from);
  }
  return null;
}

// CMX3600-style EDL: one AV event per kept piece, source and record timecodes at the (whole) frame rate.
export function edl(map, fps, title) {
  const f = Math.round(fps) || 30;
  const tc = (sec) => { let n = Math.round(sec * f); const fr = n % f; n = (n - fr) / f; return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60, fr].map((x) => String(x).padStart(2, '0')).join(':'); };
  const lines = [`TITLE: ${title}`, 'FCM: NON-DROP FRAME', ''];
  map.segments.forEach((s, i) => {
    const len = s.to - s.from;
    lines.push(`${String(i + 1).padStart(3, '0')}  AX       AV    C        ${tc(s.from)} ${tc(s.to)} ${tc(s.at)} ${tc(s.at + len)}`, `* FROM CLIP NAME: ${basename(map.source)}`, '');
  });
  return lines.join('\n');
}

// --- picture: reframing ---

const even = (n) => Math.max(2, Math.round(n / 2) * 2), down = (n) => Math.max(2, Math.floor(n / 2) * 2);

// The output frame: { w, h } and the filter chain from the source picture. focus = [x, y] in 0..1 of the source.
export function framing(info, { aspect = null, size = null, focus = [0.5, 0.5], blur = false } = {}) {
  const { width: W, height: H } = info;
  if (!aspect && !size) return { w: down(W), h: down(H), chain: `crop=${down(W)}:${down(H)}:0:0` }; // x264 needs even sides
  const r = aspect ? aspect[0] / aspect[1] : size[0] / size[1];
  if (blur) {
    const long = Math.max(W, H), [w, h] = size || (r >= 1 ? [even(long), even(long / r)] : [even(long * r), even(long)]);
    const bw = even(w / 4), bh = even(h / 4);
    return { w, h, chain: `split=2[bg][fg];[bg]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=12:2,scale=${w}:${h}[b];` +
      `[fg]scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=lanczos[f];[b][f]overlay=(W-w)/2:(H-h)/2,setsar=1` };
  }
  const [cw, ch] = W / H > r ? [down(H * r), down(H)] : [down(W), down(W / r)];
  const x = Math.round(Math.min(Math.max(focus[0] * W - cw / 2, 0), W - cw)), y = Math.round(Math.min(Math.max(focus[1] * H - ch / 2, 0), H - ch));
  const [w, h] = size || [cw, ch];
  return { w, h, chain: `crop=${cw}:${ch}:${x}:${y}${w !== cw || h !== ch ? `,scale=${w}:${h}:flags=lanczos` : ''},setsar=1` };
}

// --- the render: trim + concat for the picture, atrim + 10 ms crossfades for the sound ---

export function graph(keep, info, { frame, fps = null, lufs = null }) {
  const n = keep.length, parts = [];
  parts.push(`[0:v]split=${n}${keep.map((_, i) => `[v${i}]`).join('')}`);
  keep.forEach(([a, b], i) => parts.push(`[v${i}]trim=start=${r3(a)}:end=${r3(b)},setpts=PTS-STARTPTS[w${i}]`));
  parts.push(`${keep.map((_, i) => `[w${i}]`).join('')}concat=n=${n}:v=1:a=0,${frame.chain}${fps ? `,fps=${fps}` : ''},format=yuv420p[vout]`);
  if (!info.audio) return parts.join(';');
  parts.push(`[0:a]asplit=${n}${keep.map((_, i) => `[a${i}]`).join('')}`);
  // each inner join borrows 5 ms of the removed sound on both sides, so the overlap costs no length and nothing drifts
  keep.forEach(([a, b], i) => parts.push(`[a${i}]atrim=start=${r3(i ? a - XF : a)}:end=${r3(i < n - 1 ? b + XF : b)},asetpts=PTS-STARTPTS[b${i}]`));
  let last = 'b0';
  for (let i = 1; i < n; i++) { parts.push(`[${last}][b${i}]acrossfade=d=${XF * 2}:c1=tri:c2=tri[x${i}]`); last = `x${i}`; }
  parts.push(`[${last}]${lufs != null ? `loudnorm=I=${lufs}:TP=-1:LRA=11,` : ''}aresample=48000[aout]`);
  return parts.join(';');
}

async function render(info, keep, out, opts) {
  const g = graph(keep, info, opts), part = out + '.part';
  const fc = g.length > 30000 ? (writeFileSync(out + '.graph', g), ['-/filter_complex', out + '.graph']) : ['-filter_complex', g]; // long graphs past the command-line limit
  try {
    await runAsync('ffmpeg', ['-v', 'error', '-y', '-i', info.file, ...fc, '-map', '[vout]', ...(info.audio ? ['-map', '[aout]', '-c:a', 'aac', '-b:a', '192k'] : []),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart', '-f', 'mp4', part], 'ffmpeg could not cut the video');
    renameSync(part, out);
  } finally {
    for (const f of [part, out + '.graph']) try { unlinkSync(f); } catch { /* not there */ }
  }
}

// --- the command ---

const USAGE = `usage: fm cut silences <video> [--min 0.4] [--pad 0.08] [--db -35]
       fm cut words <video> --words words.json [--drop "${FILLERS}"]
       fm cut segments <video> --keep "0-3.2,5.1-9" | --drop "…"
       fm cut fit <video> --aspect 9:16 [--focus x,y | --blur-bg]
  all: [-o out.mp4] [--preset ${Object.keys(PRESETS).join('|')}] [--size WxH] [--plan] [--json]`;

const num = (v, d) => (v == null || v === true ? d : Number(v));
const pair = (v, sep, what) => { const p = String(v).split(sep).map(Number); if (p.length !== 2 || !p.every((x) => x >= 0 && Number.isFinite(x))) throw new FmError(`bad ${what} "${v}"`); return p; };

export async function cut(mode, file, flags = {}) {
  if (!['silences', 'words', 'segments', 'fit'].includes(mode) || !file) throw new FmError(USAGE);
  const info = probe(resolve(file)), dur = info.duration, notes = [];
  if (!(dur > 0)) throw new FmError(`${file} has no duration`);
  const preset = flags.preset ? PRESETS[flags.preset] : null;
  if (flags.preset && !preset) throw new FmError(`unknown preset "${flags.preset}" — one of ${Object.keys(PRESETS).join(', ')}`);
  const needSound = () => { if (!info.audio) throw new FmError(`${file} has no audio stream — \`fm cut ${mode}\` listens to the sound`); };

  let keep;
  if (mode === 'silences') {
    needSound();
    const s = speech(info.file, { min: num(flags.min, 0.4), pad: num(flags.pad, 0.08), db: num(flags.db, -35), duration: dur });
    keep = s.keep;
    notes.push(`noise floor ${s.floor} dBFS, threshold ${num(flags.db, -35)} dBFS`);
  } else if (mode === 'words') {
    if (!flags.words || flags.words === true) throw new FmError('fm cut words needs --words <file.json> (word timings of this video)');
    const { ranges, found } = fillerRanges(readWords(resolve(flags.words)), flags.drop && flags.drop !== true ? flags.drop : FILLERS, num(flags.pad, 0.05));
    keep = complement(ranges, dur);
    notes.push(found.length ? `dropped ${found.length}: ${[...new Set(found)].map((w) => `${w} ×${found.filter((x) => x === w).length}`).join(', ')}` : 'no filler found');
  } else if (mode === 'segments') {
    const k = flags.keep && flags.keep !== true, d = flags.drop && flags.drop !== true;
    if (k === d) throw new FmError('fm cut segments needs either --keep "a-b,…" or --drop "a-b,…"');
    keep = k ? parseRanges(flags.keep, dur) : complement(parseRanges(flags.drop, dur), dur);
  } else keep = [[0, dur]];
  keep = snap(tidy(keep, dur, 0.05), info.fps);
  if (!keep.length) throw new FmError(`nothing left after cutting ${file}${mode === 'silences' ? ` — is the sound below ${num(flags.db, -35)} dBFS? try --db ${Math.round(num(flags.db, -35) - 10)}` : ''}`);

  const aspect = flags.aspect && flags.aspect !== true ? pair(flags.aspect, ':', 'aspect (write W:H, e.g. 9:16)') : null;
  const size = flags.size && flags.size !== true ? pair(flags.size, 'x', 'size (write WxH, e.g. 1080x1920)') : preset?.size || null;
  if (mode === 'fit' && !aspect && !size) throw new FmError('fm cut fit needs --aspect W:H (or --preset / --size)');
  const focus = flags.focus && flags.focus !== true ? pair(flags.focus, ',', 'focus (write x,y between 0 and 1)') : [0.5, 0.5];
  const frame = framing(info, { aspect, size, focus, blur: !!flags['blur-bg'] });
  const lufs = flags.lufs != null && flags.lufs !== true ? Number(flags.lufs) : preset?.lufs ?? null;

  const out = resolve(flags.o || flags.out || join(dirname(info.file), `${basename(info.file, extname(info.file))}.${mode === 'fit' ? 'fit' : 'cut'}.mp4`));
  if (out === info.file) throw new FmError('the output would overwrite the source — pass -o <other file>');
  const base = out.slice(0, -extname(out).length || undefined), map = timemap(keep, info.file, dur);
  if (preset?.max && map.duration > preset.max) notes.push(`warning  ${map.duration} s is longer than ${flags.preset} allows (${preset.max} s)`);
  const plan = { mode, source: info.file, sourceDuration: map.sourceDuration, duration: map.duration, removed: r3(dur - map.duration), joins: keep.length - 1,
    keep: keep.map(([a, b]) => [r3(a), r3(b)]), size: [frame.w, frame.h], fps: preset?.fps || r3(info.fps), lufs, notes,
    ...(flags.plan || flags['dry-run'] ? {} : { out, edl: base + '.edl', timemap: base + '.timemap.json' }) };

  if (!plan.out) return flags.json ? plan : report(plan);
  await render(info, keep, out, { frame, fps: preset?.fps || null, lufs });
  writeFileSync(plan.edl, edl(map, plan.fps, basename(out)));
  writeFileSync(plan.timemap, JSON.stringify(map, null, 1) + '\n');
  return flags.json ? plan : report(plan);
}

export function report(p) {
  const rows = [];
  for (let i = 0; i < p.keep.length; i += 6) rows.push('  ' + p.keep.slice(i, i + 6).map(([a, b]) => `${a.toFixed(2)}-${b.toFixed(2)}`).join('  '));
  return [
    `cut ${p.mode}  ${basename(p.source)}  ${p.sourceDuration.toFixed(2)} s → ${p.duration.toFixed(2)} s  (−${p.removed.toFixed(2)} s, ${p.keep.length} piece${p.keep.length > 1 ? 's' : ''})  ${p.size.join('×')} @ ${p.fps} fps${p.lufs != null ? `, ${p.lufs} LUFS` : ''}`,
    'keep', ...rows, ...p.notes.map((n) => (n.startsWith('warning') ? n : `note  ${n}`)),
    p.out ? `wrote ${p.out}\n      ${p.edl}\n      ${p.timemap}` : 'plan only — nothing written',
  ].join('\n');
}
