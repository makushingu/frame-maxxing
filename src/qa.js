// fm qa — what a frame-by-frame look at a render can catch automatically. Reads the decoded video
// at low resolution and reports: single-frame pops (a frame that jumps and jumps back), dead time
// (stretches where nothing moves), hard cuts and how they match the film's scene labels, luminance
// flashes, black stretches, whether the last frame matches the first (loops), the motion curve per
// second, and the sound: EBU R128 loudness, true peak, loudness range and silent gaps.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ebur128 } from './audio.js';
import { FmError } from './project.js';

const W = 96, H = 54;

function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,r_frame_rate,avg_frame_rate,width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new FmError(`cannot read ${file}: ${(r.stderr || '').trim()}`);
  const j = JSON.parse(r.stdout), s = j.streams.find((x) => x.codec_type === 'video');
  if (!s) throw new FmError(`${file} has no video stream`);
  const rate = (x) => { const [n, d] = String(x).split('/').map(Number); return n && d ? n / d : 0; };
  return { fps: rate(s.r_frame_rate) || rate(s.avg_frame_rate) || 30, width: s.width, height: s.height, duration: Number(j.format.duration), audio: j.streams.some((x) => x.codec_type === 'audio') };
}

function frames(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${W}:${H},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new FmError(`ffmpeg could not decode ${file}: ${String(r.stderr || '').trim().split('\n').pop()}`);
  const size = W * H, out = [];
  for (let i = 0; i + size <= r.stdout.length; i += size) out.push(r.stdout.subarray(i, i + size));
  if (!out.length) throw new FmError(`no frame could be decoded from ${file}`);
  return out;
}

// One more pass for what ffmpeg's own filters measure: black stretches, and on the sound loudness and silences.
function measure(file, audio) {
  const r = spawnSync('ffmpeg', ['-nostats', '-hide_banner', '-i', file, '-map', '0:v:0', '-vf', 'scale=192:-2,blackdetect=d=0.5:pix_th=0.1',
    ...(audio ? ['-map', '0:a:0', '-af', `ebur128=peak=true:framelog=verbose,silencedetect=n=-50dB:d=0.5`] : []), '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new FmError(`ffmpeg could not measure ${file}: ${(r.stderr || '').trim().split('\n').pop()}`);
  const span = (re) => [...r.stderr.matchAll(re)].map((m) => ({ from: +Number(m[1]).toFixed(2), to: +Number(m[2]).toFixed(2), seconds: +(m[2] - m[1]).toFixed(2) }));
  const silences = [];
  for (const m of r.stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    if (m[1] === 'start') silences.push({ from: Math.max(0, +Number(m[2]).toFixed(2)) });
    else if (silences.length) Object.assign(silences.at(-1), { to: +Number(m[2]).toFixed(2) });
  }
  return { black: span(/black_start:([\d.]+) black_end:([\d.]+)/g), sound: audio ? { ...ebur128(r.stderr), silences } : null };
}

const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };

const LUM = Array.from({ length: 256 }, (_, v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });

// scenes: the film's "scene:" labels and their times (renderScenes), to hold the cuts to the plan.
export function qa(file, { loop = false, lufs = -14, scenes = null } = {}) {
  if (!existsSync(file)) throw new FmError(`no such file ${file}`);
  const info = probe(file), f = frames(file), fps = info.fps;
  if (!(info.duration > 0)) info.duration = f.length / fps;
  const d = f.slice(1).map((x, i) => diff(x, f[i]));
  const t = (i) => +(i / fps).toFixed(2);
  // A pop: frame i differs a lot from both neighbours while the neighbours are close to each other.
  const pops = [];
  for (let i = 1; i < f.length - 1; i++) {
    const a = d[i - 1], b = d[i], around = diff(f[i - 1], f[i + 1]);
    if (a > 6 && b > 6 && around < Math.min(a, b) / 3) pops.push({ at: t(i), jump: +Math.min(a, b).toFixed(1) });
  }
  // Hard cuts: a jump far above the local motion level that does not come back.
  const cuts = [];
  for (let i = 0; i < d.length; i++) {
    const local = median(d.slice(Math.max(0, i - 6), i).concat(d.slice(i + 1, i + 7)));
    if (d[i] > 14 && d[i] > 4 * (local + 1) && !pops.some((p) => Math.abs(p.at - t(i + 1)) < 0.05)) cuts.push(t(i + 1));
  }
  // Dead time: ≥ 1 s where consecutive frames barely change.
  const dead = [];
  let run = 0;
  for (let i = 0; i <= d.length; i++) {
    if (i < d.length && d[i] < 0.25) run++;
    else { if (run / fps >= 1) dead.push({ from: t(i - run), to: t(i), seconds: +(run / fps).toFixed(2) }); run = 0; }
  }
  const perSec = [];
  for (let s = 0; s * fps < d.length; s++) {
    const seg = d.slice(Math.round(s * fps), Math.round((s + 1) * fps));
    perSec.push(+(seg.reduce((a, b) => a + b, 0) / seg.length).toFixed(1));
  }
  const mean = perSec.reduce((a, b) => a + b, 0) / (perSec.length || 1);
  const sd = Math.sqrt(perSec.reduce((a, b) => a + (b - mean) ** 2, 0) / (perSec.length || 1));
  // A loop is seamless when the jump from the last frame to the first is like any other step: no bigger (a jump), not
  // nil while the film moves (the last frame repeats the first: a held frame), and at the same speed in and out.
  const step = median(d), loopGap = +diff(f[0], f[f.length - 1]).toFixed(2);
  const speed = d.length ? +((d[d.length - 1] + 0.05) / (d[0] + 0.05)).toFixed(2) : 1, duplicate = step >= 0.5 && loopGap < step / 2;
  // Photosensitivity: a flash is a pair of opposite swings of ≥ 10 % in the frame's mean relative luminance, the darker
  // side under 80 %; more than 3 flashes in any one second is over the WCAG 2.3.1 / ITU-R BT.1702 limit.
  const lum = f.map((px) => { let x = 0; for (let i = 0; i < px.length; i++) x += LUM[px[i]]; return x / px.length; });
  const swings = [];
  let hi = lum[0], lo = lum[0], dir = 0;
  for (let i = 1; i < lum.length; i++) {
    const v = lum[i]; hi = Math.max(hi, v); lo = Math.min(lo, v);
    if (dir <= 0 && v - lo >= 0.1 && lo < 0.8) { swings.push(i); dir = 1; hi = lo = v; } else if (dir >= 0 && hi - v >= 0.1 && v < 0.8) { swings.push(i); dir = -1; hi = lo = v; }
  }
  let most = 0, worst = null;
  for (let a = 0, b = 0; b < swings.length; b++) { while (swings[b] - swings[a] >= fps) a++; if (b - a + 1 > most) { most = b - a + 1; worst = t(swings[a]); } }
  // The render against the plan: each scene label after the start lands on a hard cut (or the scene dissolves in).
  let plan = null;
  if (scenes) {
    const marks = Object.entries(scenes).filter(([k, v]) => k.startsWith('scene:') && v > 0.05 && v < info.duration - 0.05).sort((a, b) => a[1] - b[1]);
    plan = {
      scenes: marks.map(([name, at]) => { const c = cuts.reduce((b, x) => (Math.abs(x - at) < Math.abs(b - at) ? x : b), Infinity), on = Math.abs(c - at) <= 0.25; return { name, at, cut: on ? c : null, off: on ? Math.round((c - at) * fps) : null }; }),
      unplanned: cuts.filter((c) => marks.every(([, v]) => Math.abs(c - v) > 0.25)),
    };
  }
  const m = measure(file, info.audio);
  const sound = m.sound && { lufs: m.sound.lufs ?? null, peak: m.sound.peak ?? null, lra: m.sound.lra ?? null, target: lufs,
    silences: m.sound.silences.map((x) => { const to = x.to ?? +info.duration.toFixed(2); return { from: x.from, to, seconds: +(to - x.from).toFixed(2) }; }) };
  // The opening and the whole: what separates a film people watch from a slide deck that happens to move. Measured on
  // 15 films the user signed off (2026-10) against a one-line film by a new user: their strongest second in the first
  // 5 s was 2.0–24 (median ~6) with no still stretch over 1.1 s there, and the whole film averaged 0.85–5.8; the
  // one-line film peaked at 0.9 in its first 5 s, stood still from 0.95 to 4.2 s and averaged 0.18 with no cut.
  const head = perSec.slice(0, 5), stillHead = dead.filter((x) => x.from < 5 && x.seconds >= 1.5);
  const opening = { peak: head.length ? Math.max(...head) : 0, still: stillHead, flat: info.duration >= 6 && ((head.length ? Math.max(...head) : 0) < 1.5 || stillHead.length > 0) };
  const flatFilm = info.duration >= 6 && mean < 0.6 && cuts.length / info.duration * 60 < 3;
  // Frame 0 is the poster: feeds and players show it before the film plays, a README GIF shows it while it loads, a
  // share preview often is it. "Content" = pixels away from the frame's median grey and edges between neighbours.
  // Measured 2026-10-22: films that open on their subject had 7–94 % such pixels and 2–18 % edges in frame 0; a blank
  // page, black, or a lone small mark on black had under 2.5 % and 1.2 % (three of the user's approved films opened
  // that way, fading up over ~2 s — fine to watch, an empty poster).
  const content = (px) => {
    const m = median(px);
    let far = 0, edges = 0;
    for (let i = 0; i < px.length; i++) {
      if (Math.abs(px[i] - m) > 16) far++;
      if (i % W < W - 1 && Math.abs(px[i] - px[i + 1]) > 20) edges++;
    }
    return { far: far / px.length, edges: edges / (H * (W - 1)) };
  };
  const filled = (c) => c.far >= 0.05 && c.edges >= 0.015;
  const c0 = f.length ? content(f[0]) : { far: 0, edges: 0 };
  let arrives = null;
  for (let i = 0; i < f.length && i < fps * 10; i++) if (filled(content(f[i]))) { arrives = t(i); break; }
  const firstFrame = { far: +c0.far.toFixed(3), edges: +c0.edges.toFixed(3), empty: c0.far < 0.03 && c0.edges < 0.012, contentAt: arrives };
  return {
    file, ...info, frames: f.length,
    pops, cuts, dead,
    motion: { perSecond: perSec, mean: +mean.toFixed(2), contrast: +(sd / (mean + 1e-6)).toFixed(2) },
    opening, flatFilm, firstFrame, black: m.black, flashes: { perSecond: most >> 1, at: worst }, plan, sound,
    loop: { firstLastDiff: loopGap, step: +step.toFixed(2), speed, duplicate, seamless: !duplicate && loopGap <= Math.max(1.5, 2 * step) && speed >= 0.5 && speed <= 2, checked: loop },
  };
}

export function report(r) {
  const lines = [`${r.file}  ${r.width}×${r.height}  ${r.fps.toFixed(2)} fps  ${r.duration.toFixed(2)} s`];
  lines.push(r.pops.length ? `✗ ${r.pops.length} single-frame pop(s): ${r.pops.slice(0, 12).map((p) => p.at + 's').join(', ')} — look at these frames (fm look <dir> --at …); usually an element shown one frame early or a fromTo rendering its start state` : '✓ no single-frame pops');
  lines.push(r.dead.length ? `${r.dead.some((x) => x.seconds > 2) ? '✗' : '·'} still for ≥1 s: ${r.dead.map((x) => `${x.from}–${x.to}s`).join(', ')} — fine for a reading hold or an end card, dead time anywhere else` : '✓ no stretch of ≥1 s without motion');
  lines.push(`· ${r.cuts.length} hard cut(s)${r.cuts.length ? ': ' + r.cuts.slice(0, 20).join(', ') + 's' : ''}  (average shot ${(r.duration / (r.cuts.length + 1)).toFixed(1)} s)`);
  lines.push(`· motion per second: ${r.motion.perSecond.join(' ')}  (contrast ${r.motion.contrast}${r.motion.contrast < 0.35 ? ' — very even: the film may feel flat; give it fast and slow moments' : ''})`);
  if (r.firstFrame && r.firstFrame.empty) lines.push(`✗ frame 0 is nearly empty — it is the poster feeds, players and README GIFs show before the film plays${r.firstFrame.contentAt != null ? `; the frame fills at ${r.firstFrame.contentAt}s` : ''}. Open on the subject already in frame (in motion), not on a blank, a black or a lone small mark the film builds from`);
  if (r.opening && r.opening.flat) lines.push(`✗ flat opening: the strongest second of the first 5 s moves ${r.opening.peak}${r.opening.still.length ? `, still ${r.opening.still.map((x) => `${x.from}–${x.to}s`).join(', ')}` : ''} — films people kept peaked at 2–24 (median ~6) there with no still stretch over 1 s. Open on a big move (a push, a whip, a flood, the result slammed in) and land the first burst before 5 s, unless the brief asked for calm`);
  if (r.flatFilm) lines.push(`✗ the whole film barely moves (mean ${r.motion.mean}, ${r.cuts.length} cuts) — it reads as slides. Films people kept averaged 0.85–5.8: cut, change shot scale, bring in a montage burst (direction.md)`);
  lines.push(r.flashes.perSecond > 3 ? `✗ ${r.flashes.perSecond} luminance flashes in one second from ${r.flashes.at}s — over 3 a second can trigger seizures in photosensitive viewers: slow the strobe, shrink it or soften its contrast` : '✓ no flashing over 3 a second');
  if (r.black.length) lines.push(`${r.black.some((x) => x.to < r.duration - 0.1) ? '✗' : '·'} black for ≥0.5 s: ${r.black.map((x) => `${x.from}–${x.to}s`).join(', ')} — a fade-out at the end is fine; anywhere else it reads as a broken file`);
  if (r.plan) {
    const off = r.plan.scenes.filter((x) => x.off != null && Math.abs(x.off) > 1), none = r.plan.scenes.filter((x) => x.cut == null);
    lines.push(`${off.length ? '✗' : '·'} scene labels: ${r.plan.scenes.length - none.length} of ${r.plan.scenes.length} land on a hard cut${off.length ? `; off by more than a frame: ${off.map((x) => `${x.name} ${x.at}s (${x.off > 0 ? '+' : ''}${x.off} frames)`).join(', ')}` : ''}${none.length ? `; no cut at ${none.map((x) => `${x.name} ${x.at}s`).join(', ')} (a dissolve, or the scene does not change the picture)` : ''}${r.plan.unplanned.length ? `; cuts with no scene label: ${r.plan.unplanned.join(', ')}s` : ''}`);
  }
  if (!r.sound) lines.push('· no audio stream');
  else if (r.sound.lufs == null) lines.push('✗ the audio stream is silent');
  else {
    const loud = Math.abs(r.sound.lufs - r.sound.target) > 1, hot = r.sound.peak > -1;
    lines.push(`${loud || hot ? '✗' : '✓'} loudness ${r.sound.lufs} LUFS (target ${r.sound.target} ±1), true peak ${r.sound.peak} dBTP (max -1), range ${r.sound.lra} LU${loud ? ` — ${r.sound.lufs < r.sound.target ? 'raise' : 'lower'} the master by ${Math.abs(r.sound.target - r.sound.lufs).toFixed(1)} dB` : ''}${hot ? ' — peaks will clip after the platform re-encodes it: limit the master' : ''}`);
    if (r.sound.silences.length) lines.push(`· silent for ≥0.5 s: ${r.sound.silences.map((x) => `${x.from}–${x.to}s`).join(', ')} — a drop before the payoff is a tool; a hole in the track is not`);
  }
  if (r.loop.checked) lines.push(r.loop.seamless ? `✓ last frame leads into the first (diff ${r.loop.firstLastDiff}, a step is ${r.loop.step}) — loops cleanly` : r.loop.duplicate ? `✗ the last frame repeats the first — the loop holds one frame twice; end one step before the start` : `✗ last frame differs from the first (diff ${r.loop.firstLastDiff}, a step is ${r.loop.step}, speed in/out ${r.loop.speed}) — it will jump as a loop`);
  return lines.join('\n');
}

// The scene labels of the render of `file` as fm render logged them in <project>/.fm/renders.jsonl; null if not logged.
export function renderScenes(om, file) {
  let rows = [];
  try { rows = readFileSync(join(om, 'renders.jsonl'), 'utf8').trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return null; }
  return rows.reverse().find((x) => x.out === file)?.scenes || null;
}

// fm qa --sheet — the whole film as a few pictures: frames at a steady rate, tiled left to right, top to
// bottom. Looking at one still per scene finds layout faults; looking at every quarter second finds what a
// viewer feels: a stretch where neighbouring tiles are the same picture (dead), a run of scenes that are all
// the same picture with different content (slides), the one frame where something is half-way and ugly.
export function sheet(file, outDir, { fps = 4, cols = 6, rows = 6, width = 384 } = {}) {
  if (!existsSync(file)) throw new FmError(`no such video: ${file}`);
  const p = probe(file), per = cols * rows, stem = basename(file).replace(/\.[^.]+$/, '');
  mkdirSync(outDir, { recursive: true });
  for (const f of readdirSync(outDir)) if (f.startsWith(`${stem}-sheet`)) unlinkSync(join(outDir, f));
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', `fps=${fps},scale=${width}:-2,tile=${cols}x${rows}`, join(outDir, `${stem}-sheet%d.jpg`)]);
  if (r.status !== 0) throw new FmError(`ffmpeg could not tile ${file}`);
  const files = readdirSync(outDir).filter((f) => f.startsWith(`${stem}-sheet`)).sort((a, b) => parseInt(a.split('sheet').pop(), 10) - parseInt(b.split('sheet').pop(), 10)).map((f) => join(outDir, f));
  return { files, fps, cols, rows, sheets: files.map((f, i) => ({ file: f, from: i * per / fps, to: Math.min(p.duration, (i + 1) * per / fps) })) };
}

export function sheetReport(s) {
  return [`sheets   ${s.fps} frames a second, read left to right; one row is ${(s.cols / s.fps).toFixed(2)} s`,
    ...s.sheets.map((x) => `         ${x.from.toFixed(1)}–${x.to.toFixed(1)} s  ${x.file}`),
    '         look for: neighbouring tiles that are the same picture (dead), scenes that are the same layout with other content (slides), a tile caught half-way that is ugly'].join('\n');
}
