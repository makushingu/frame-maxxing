// fm qa, the music side: does the rendered sound sit on a steady beat grid, do the hits land on it, and is the sound in
// the file where the planned soundtrack put it (AAC priming, mux offsets)?
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { mixPcm } from './audio.js';
import { analyze } from './beats.js';
import { levels, median, pcm } from './media.js';

const RATE = 48000, HOP = 0.005;

// Onsets: 5 ms blocks of log energy; a block that rises ≥ 4 dB over the two before it, is the biggest rise within
// 40 ms and is not in the noise floor (45 dB under the loudest block) starts a hit.
export function onsets(x, rate = RATE) {
  const e = levels(x, Math.round(rate * HOP), 1e-10), n = e.length, rise = new Float64Array(n);
  let top = -Infinity;
  for (const v of e) top = Math.max(top, v);
  for (let b = 2; b < n; b++) rise[b] = Math.max(0, e[b] - Math.max(e[b - 1], e[b - 2]));
  const out = [];
  for (let b = 2; b < n; b++) {
    if (rise[b] < 4 || e[b] < top - 45) continue;
    let peak = true;
    for (let k = Math.max(0, b - 8); k <= Math.min(n - 1, b + 8) && peak; k++) if (rise[k] > rise[b] || (rise[k] === rise[b] && k < b)) peak = false;
    if (peak) out.push(+(b * HOP).toFixed(3));
  }
  return out;
}

// Least-squares beat grid t = phase + n·period through the onsets near it, from a first period (and phase) guess.
export function fitGrid(times, period, phase = null) {
  if (phase == null) { let c = 0, s = 0; for (const t of times) { c += Math.cos(2 * Math.PI * t / period); s += Math.sin(2 * Math.PI * t / period); } phase = Math.atan2(s, c) / (2 * Math.PI) * period; }
  let kept = [];
  for (let it = 0; it < 6; it++) {
    kept = times.map((t) => ({ t, n: Math.round((t - phase) / period) })).filter((p) => Math.abs(p.t - phase - p.n * period) < period / 6);
    if (kept.length < 4) return null;
    const mn = kept.reduce((a, p) => a + p.n, 0) / kept.length, mt = kept.reduce((a, p) => a + p.t, 0) / kept.length;
    let sxy = 0, sxx = 0;
    for (const p of kept) { sxy += (p.n - mn) * (p.t - mt); sxx += (p.n - mn) ** 2; }
    if (!sxx) return null;
    period = sxy / sxx; phase = mt - period * mn;
  }
  const res = kept.map((p) => ({ t: p.t, r: p.t - phase - p.n * period }));
  // drift: the worst 4 s window whose onsets sit, on the median, off the one straight grid
  let drift = { ms: 0, at: null };
  for (let w = 0; w <= (times.at(-1) ?? 0); w += 2) {
    const r = res.filter((p) => p.t >= w && p.t < w + 4).map((p) => p.r);
    if (r.length >= 3 && Math.abs(median(r)) * 1000 > Math.abs(drift.ms)) drift = { ms: +(median(r) * 1000).toFixed(1), at: w };
  }
  return { bpm: +(60 / period).toFixed(2), period, phase: ((phase % period) + period) % period, onsets: kept.length, of: times.length, residualMs: +(Math.sqrt(res.reduce((a, p) => a + p.r * p.r, 0) / res.length) * 1000).toFixed(1), drift };
}

// Where each hit falls on the grid: on a beat, on the eighth between two, or off (tolerance in seconds).
export function onGrid(grid, hits, tol) {
  const off = (t, shift) => { const u = (t - grid.phase - shift) / grid.period; return Math.abs(u - Math.round(u)) * grid.period; };
  const beat = hits.filter((t) => off(t, 0) <= tol), eighth = hits.filter((t) => off(t, 0) > tol && off(t, grid.period / 2) <= tol);
  return { hits: hits.length, beat: beat.length, eighth: eighth.length, off: hits.filter((t) => !beat.includes(t) && !eighth.includes(t)) };
}

// Lag (samples) of `b` after `a`, within ±max: envelope cross-correlation (16-sample blocks), then sample-exact around it.
export function lag(a, b, max = RATE / 5) {
  const env = (x) => { const m = Math.floor(x.length / 16), e = new Float32Array(m); for (let i = 0; i < m; i++) { let s = 0; for (let k = 0; k < 16; k++) s += Math.abs(x[i * 16 + k]); e[i] = s; } return e; };
  const xc = (x, y, k) => { let s = 0; const i0 = Math.max(0, -k), i1 = Math.min(x.length, y.length - k); for (let i = i0; i < i1; i++) s += x[i] * y[i + k]; return s; };
  const ea = env(a), eb = env(b), M = Math.ceil(max / 16);
  let best = 0, bv = -Infinity;
  for (let k = -M; k <= M; k++) { const v = xc(ea, eb, k); if (v > bv) { bv = v; best = k; } }
  let fine = best * 16, fv = -Infinity;
  for (let k = best * 16 - 24; k <= best * 16 + 24; k++) { const v = xc(a, b, k); if (v > fv) { fv = v; fine = k; } }
  const ea2 = xc(a, a, 0), eb2 = xc(b, b, 0);
  return { samples: fine, match: ea2 > 0 && eb2 > 0 ? +(fv / Math.sqrt(ea2 * eb2)).toFixed(2) : 0 };
}

// What fm qa holds the render to: the soundtrack fm sound wrote and the planned hits (effects from .fm/sound.json,
// scene cuts from the render log). tracks: the sound tracks fm render mixed (render log); when other tracks than the
// soundtrack were mixed (a voice, an <audio>, a clip's sound), the render is held to their planned sum, and the beat
// grid is read on the soundtrack alone (the music stem: a voice on top hides its pulse).
export function soundPlan(root, om, scenes, tracks = null) {
  const soundtrack = join(root, 'assets', 'sound.wav');
  let hits = [];
  try { hits = JSON.parse(readFileSync(join(om, 'sound.json'), 'utf8')).hits || []; } catch { /* no plan */ }
  for (const [k, v] of Object.entries(scenes || {})) if (k.startsWith('scene:') && v > 0.05) hits.push(v);
  const others = (tracks || []).filter((t) => t.file && resolve(root, t.file) !== soundtrack);
  const mix = others.length ? tracks.map((t) => ({ ...t, file: resolve(root, t.file), duration: t.duration == null ? Infinity : t.duration })) : null;
  return { soundtrack: existsSync(soundtrack) ? soundtrack : null, mix, hits: [...new Set(hits.map((t) => +Number(t).toFixed(3)))].sort((a, b) => a - b) };
}

export function sync(file, { fps = 30, soundtrack = null, mix = null, hits = [] } = {}) {
  const x = pcm(file), tol = 3 / fps;
  // the pulse: on the music stem when other tracks were mixed over it, else on the file itself
  const stem = mix && soundtrack && mix.some((t) => t.file === soundtrack) ? soundtrack : null;
  const music = stem ? pcm(stem) : x;
  const on = onsets(music);
  let an = null;
  try { an = analyze({ L: music, R: music, rate: RATE }); } catch { /* too short or no pulse */ }
  const grid = an && an.confidence >= 0.3 && on.length >= 4 ? fitGrid(on, 60 / an.bpm, an.beats[0]) : null;
  if (grid && stem) grid.stem = stem;
  const marks = hits.length ? hits : on;
  const out = { onsets: on.length, stem, grid, fit: grid && { source: hits.length ? 'plan' : 'onsets', tolerance: +tol.toFixed(3), ...onGrid(grid, marks, tol) }, offset: null };
  const missing = (mix || []).filter((t) => !existsSync(t.file)).map((t) => t.file);
  if (missing.length) out.offset = { missing };
  else if (mix || soundtrack) {
    // as players that read the mp4 edit list hear it, and as the raw packets are (the encoder's priming included)
    const plan = mix ? mixPcm(mix, x.length / RATE, { secs: 20 }) : pcm(soundtrack, { secs: 20 }), played = lag(plan, x.subarray(0, plan.length)), raw = /\.(mp4|mov|m4a|m4v)$/i.test(file) ? lag(plan, pcm(file, { pre: ['-ignore_editlist', '1'], secs: 20 })) : played;
    out.offset = { soundtrack: mix ? mix.map((t) => t.file) : soundtrack, mixed: !!mix, samples: played.samples, frames: +(played.samples / RATE * fps).toFixed(2), match: played.match, priming: raw.samples - played.samples };
  }
  return out;
}

export function syncReport(s, fps) {
  const lines = [], fr = (ms) => (ms / 1000 * fps).toFixed(1), stem = s.grid?.stem ? ` on the music stem ${basename(s.grid.stem)}` : '';
  if (!s.grid) lines.push('· beat grid: no steady pulse found in the ' + (s.stem ? 'music stem' : 'sound') + ' (no music, or rubato) — hits not checked against a grid');
  else {
    const f = s.fit, pct = Math.round((f.beat / (f.hits || 1)) * 100), drift = Math.abs(s.grid.drift.ms) > 1000 / fps;
    lines.push(`${pct < 60 && f.source === 'plan' ? '✗' : '·'} beat grid ${s.grid.bpm} bpm${stem} (least squares through ${s.grid.onsets} of ${s.grid.of} onsets, residual ${s.grid.residualMs} ms): ${f.beat} of ${f.hits} ${f.source === 'plan' ? 'planned hits and cuts' : 'onsets'} within 3 frames of a beat (${pct} %)${f.eighth ? `, ${f.eighth} on an eighth` : ''}${f.off.length && f.source === 'plan' ? `; off the grid: ${f.off.slice(0, 8).map((t) => t + 's').join(', ')}` : ''}`);
    lines.push(`${drift ? '✗' : '✓'} grid drift: worst 4 s window ${s.grid.drift.ms} ms (${fr(s.grid.drift.ms)} frames)${s.grid.drift.at != null ? ` from ${s.grid.drift.at}s` : ''}${drift ? ' — the pulse wanders off one steady tempo: a bent score (fm sound tempo stretches) or a track that drifts; keep cuts on FM.beat(n), not on a fixed bpm' : ''}`);
  }
  if (s.offset) {
    const o = s.offset, late = Math.abs(o.frames) > 0.5, ms = (o.samples / RATE * 1000).toFixed(1);
    const what = o.mixed ? `the planned mix (${o.soundtrack.map((f) => basename(f)).join(' + ')})` : o.soundtrack;
    if (o.missing) lines.push(`· sound vs the planned mix not checked: ${o.missing.join(', ')} no longer exist${o.missing.length > 1 ? '' : 's'}`);
    else if (o.match < 0.5) lines.push(`· the sound does not match ${what} (correlation ${o.match}): rendered from another mix — run fm render again`);
    else lines.push(`${late ? '✗' : '✓'} sound vs ${o.mixed ? what : 'the planned soundtrack'}: ${o.samples} samples (${ms} ms, ${o.frames} frames) ${late ? `${o.samples > 0 ? 'late' : 'early'} — every hit is off by that much` : 'apart, as players hear it'}${o.priming ? `; the AAC encoder's ${o.priming} samples of priming (${(o.priming / RATE * fps).toFixed(2)} frames) are hidden by the file's edit list` : ''}`);
  }
  return lines;
}
