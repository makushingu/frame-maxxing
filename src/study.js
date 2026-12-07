// fm study — the rhythm of someone else's film: its cuts, shot lengths, motion and loudness per second, its beat and
// whether the cuts sit on it, the colour moves per section, and contact sheets of every cut. Copy the rhythm and the
// energy; never the palette, the type or the layout.
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { analyze } from './beats.js';
import { FmError, run } from './project.js';
import { onsets, pcm } from './sync.js';

const W = 48, H = 27, PX = W * H * 3, RATE = 48000;
const r2 = (x) => Math.round(x * 100) / 100;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
const clock = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

function probe(file) {
  const j = JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,r_frame_rate,width,height:format=duration', '-of', 'json', file], `cannot read ${file}`).stdout);
  const v = j.streams.find((s) => s.codec_type === 'video');
  if (!v) throw new FmError(`${file} has no video stream`);
  const [n, d] = String(v.r_frame_rate).split('/').map(Number);
  return { duration: Number(j.format.duration) || 0, fps: n && d ? n / d : 30, width: v.width, height: v.height, audio: j.streams.some((s) => s.codec_type === 'audio') };
}

// Small RGB frames at `rate` per second.
function frames(file, rate) {
  const r = run('ffmpeg', ['-v', 'error', '-i', file, '-vf', `fps=${rate},scale=${W}:${H}:flags=area,format=rgb24`, '-f', 'rawvideo', '-'], `ffmpeg could not decode ${file}`, { encoding: 'buffer' });
  const out = [];
  for (let i = 0; i + PX <= r.stdout.length; i += PX) out.push(r.stdout.subarray(i, i + PX));
  if (!out.length) throw new FmError(`no frame could be decoded from ${file}`);
  return out;
}

const diff = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };

// Hard cuts: a step far above the motion around it (median of 6 steps each side) that is neither end of a one-frame
// flash or pop. Returns the indexes of the first frame of each new shot.
export function findCuts(f) {
  const d = f.slice(1).map((x, i) => diff(x, f[i])), cuts = [];
  for (let i = 0; i < d.length; i++) {
    const local = median(d.slice(Math.max(0, i - 6), i).concat(d.slice(i + 1, i + 7)));
    const flash = (i + 2 < f.length && diff(f[i], f[i + 2]) < d[i] / 3) || (i > 0 && diff(f[i - 1], f[i + 1]) < d[i] / 3);
    if (d[i] > 12 && d[i] > 3 * local + 4 && !flash && (!cuts.length || i + 1 - cuts.at(-1) > 1)) cuts.push(i + 1);
  }
  return { d, cuts };
}

// k-means-lite: k colours from every 4th pixel of the frames, seeded along the luminance order, 8 rounds.
export function palette(fs, k = 5) {
  const px = [];
  for (const f of fs) for (let i = 0; i < f.length; i += 12) px.push([f[i], f[i + 1], f[i + 2]]);
  if (!px.length) return [];
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const sorted = [...px].sort((a, b) => lum(a) - lum(b));
  let cs = Array.from({ length: k }, (_, j) => [...sorted[Math.floor(((j + 0.5) / k) * sorted.length)]]), counts = [];
  for (let it = 0; it < 8; it++) {
    const sum = cs.map(() => [0, 0, 0]);
    counts = cs.map(() => 0);
    for (const p of px) {
      let b = 0, bd = Infinity;
      cs.forEach((c, j) => { const dd = (c[0] - p[0]) ** 2 + (c[1] - p[1]) ** 2 + (c[2] - p[2]) ** 2; if (dd < bd) { bd = dd; b = j; } });
      sum[b][0] += p[0]; sum[b][1] += p[1]; sum[b][2] += p[2]; counts[b]++;
    }
    cs = cs.map((c, j) => (counts[j] ? sum[j].map((v) => v / counts[j]) : c));
  }
  return cs.map((c, j) => ({ hex: hex(c), share: r2(counts[j] / px.length) })).filter((c) => c.share >= 0.02).sort((a, b) => b.share - a.share);
}

// Per-second loudness (dB RMS) of a mono signal.
function loudness(x, seconds) {
  return Array.from({ length: seconds }, (_, s) => {
    const a = s * RATE, b = Math.min(x.length, a + RATE);
    let e = 0; for (let i = a; i < b; i++) e += x[i] * x[i];
    return b > a ? Math.max(-90, +(10 * Math.log10(e / (b - a) + 1e-12)).toFixed(1)) : -90;
  });
}

// The beat sheet: cuts (bursts of quick ones grouped), energy rises and falls, the music's drops, the peak.
function beatSheet({ cuts, shots, energy, drops, silences }) {
  const ev = [];
  for (let i = 0; i < cuts.length;) {
    let j = i;
    while (j + 1 < cuts.length && cuts[j + 1] - cuts[j] < 0.6) j++;
    if (j - i >= 2) ev.push({ t: cuts[i], what: `burst of ${j - i + 1} cuts to ${clock(cuts[j])} (shots ~${r2((cuts[j] - cuts[i]) / (j - i))} s)` });
    else for (let k = i; k <= j; k++) ev.push({ t: cuts[k], what: `cut, next shot ${shots[k + 1]?.toFixed(1)} s` });
    i = j + 1;
  }
  for (let s = 2; s < energy.length; s++) {
    const step = energy[s] - energy[s - 2];
    if (Math.abs(step) >= 0.3 && !ev.some((e) => e.energy && Math.abs(e.t - s) < 3)) ev.push({ t: s, energy: true, what: step > 0 ? `energy rises (${energy[s - 2]} → ${energy[s]})` : `energy falls (${energy[s - 2]} → ${energy[s]}): a stop` });
  }
  for (const d of drops) ev.push({ t: d, what: 'drop in the music (biggest energy jump on a bar line)' });
  for (const x of silences) ev.push({ t: x.from, what: `silence ${x.seconds} s` });
  const peak = energy.indexOf(Math.max(...energy));
  if (peak >= 0) ev.push({ t: peak, what: 'the peak (most energy)' });
  return ev.sort((a, b) => a.t - b.t).map((e) => ({ t: r2(e.t), what: e.what }));
}

// Pairs of frames (just before, just after) for each cut, tiled 4 across (two cuts a row), 3 rows a sheet, ≤ 4 sheets.
function sheets(file, cuts, rate, dir) {
  for (const n of readdirSync(dir)) if (/^cuts-\d+\.png$/.test(n)) unlinkSync(join(dir, n));
  const pick = cuts.length <= 24 ? cuts : Array.from({ length: 24 }, (_, i) => cuts[Math.round((i * (cuts.length - 1)) / 23)]);
  const out = [];
  for (let s = 0; s * 6 < pick.length; s++) {
    const part = pick.slice(s * 6, s * 6 + 6), terms = part.flatMap((c) => [(c - 1) / rate, c / rate]).map((t) => `lt(abs(t-${t.toFixed(4)})\\,${(0.4 / rate).toFixed(4)})`);
    const f = join(dir, `cuts-${s + 1}.png`);
    run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vf', `fps=${rate},select=${terms.join('+')},scale=320:-2,tile=4x3:padding=6:color=white`, '-fps_mode', 'passthrough', '-frames:v', '1', f], `ffmpeg could not tile the cuts of ${file}`);
    out.push({ file: f, cuts: part.map((c) => r2(c / rate)) });
  }
  return out;
}

export function study(input, { out = null } = {}) {
  const file = resolve(input);
  const info = probe(file), rate = Math.min(30, Math.round(info.fps) || 30);
  const dir = resolve(out || join(dirname(file), `${basename(file).replace(/\.[^.]+$/, '')}-study`));
  mkdirSync(dir, { recursive: true });
  const f = frames(file, rate), { d, cuts: ci } = findCuts(f);
  const duration = info.duration || f.length / rate, seconds = Math.max(1, Math.ceil(duration - 1e-6));
  const cuts = ci.map((i) => r2(i / rate)), edges = [0, ...cuts, r2(duration)];
  const shots = edges.slice(1).map((t, i) => r2(t - edges[i]));
  const longest = shots.indexOf(Math.max(...shots)), shortest = shots.indexOf(Math.min(...shots));
  const per10 = Array.from({ length: Math.ceil(duration / 10) }, (_, k) => cuts.filter((t) => t >= k * 10 && t < k * 10 + 10).length);
  const cutSet = new Set(ci.map((i) => i - 1));
  const motion = Array.from({ length: seconds }, (_, s) => { const seg = d.slice(s * rate, (s + 1) * rate).filter((_, j) => !cutSet.has(s * rate + j)); return seg.length ? r2(seg.reduce((a, b) => a + b, 0) / seg.length) : 0; });
  let audio = null;
  if (info.audio) {
    const x = pcm(file), loud = loudness(x, seconds);
    let an = null;
    try { an = analyze({ L: x, R: x, rate: RATE }); } catch { /* no pulse */ }
    const on = onsets(x), beats = an && an.confidence >= 0.3 ? an.beats : [], tol = 2 / rate;
    const near = cuts.filter((c) => beats.some((b) => Math.abs(b - c) <= tol)).length;
    const silences = [];
    loud.forEach((v, s) => { if (v < -50) { const last = silences.at(-1); if (last && last.to === s) { last.to = s + 1; last.seconds++; } else silences.push({ from: s, to: s + 1, seconds: 1 }); } });
    audio = { loudness: loud, onsetsPerSecond: Array.from({ length: seconds }, (_, s) => on.filter((t) => t >= s && t < s + 1).length), silences,
      bpm: beats.length ? an.bpm : null, confidence: an ? r2(an.confidence) : 0, drops: an ? an.drops.filter((x) => x.score >= 0.25).map((x) => x.t) : [],
      cutsOnBeat: beats.length && cuts.length ? { within: +tol.toFixed(3), cuts: near, of: cuts.length, chance: r2(Math.min(1, (2 * tol) / (60 / an.bpm))) } : null };
  }
  // energy 0–1 a second: half the motion (against the film's own 90th percentile), half the loudness (-40 dB → its top)
  const mTop = Math.max(1e-6, [...motion].sort((a, b) => a - b)[Math.floor(motion.length * 0.9)] || 0);
  const lTop = audio ? Math.max(...audio.loudness) : 0;
  const energy = motion.map((m, s) => r2(Math.min(1, m / mTop) * (audio ? 0.5 : 1) + (audio ? 0.5 * Math.max(0, Math.min(1, (audio.loudness[s] + 40) / (lTop + 40 || 1))) : 0)));
  // sections for the palette: about one per 10 s (2 to 6), each boundary moved to the nearest cut within 2 s
  const nSec = Math.max(2, Math.min(6, Math.round(duration / 10))), bounds = [0];
  for (let k = 1; k < nSec; k++) { const t = (k * duration) / nSec, c = cuts.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), Infinity); bounds.push(Math.abs(c - t) <= 2 ? c : r2(t)); }
  bounds.push(r2(duration));
  const sections = bounds.slice(1).map((to, k) => ({ from: bounds[k], to, palette: palette(f.slice(Math.round(bounds[k] * rate), Math.round(to * rate)).filter((_, j) => j % 3 === 0)) }));
  const result = {
    file, ...info, analysedFps: rate,
    cuts, shots: { count: shots.length, mean: r2(duration / shots.length), median: median(shots), shortest: { seconds: shots[shortest], at: edges[shortest] }, longest: { seconds: shots[longest], at: edges[longest] }, lengths: shots },
    cutsPer10s: per10, motion, energy, audio, sections,
    beatSheet: beatSheet({ cuts, shots, energy, drops: audio?.drops || [], silences: audio?.silences || [] }),
    sheets: cuts.length ? sheets(file, ci, rate, dir) : [],
  };
  writeFileSync(join(dir, 'study.json'), JSON.stringify(result, null, 1));
  writeFileSync(join(dir, 'study.md'), markdown(result));
  return { dir, result };
}

const bar = (xs) => xs.map((v) => '▁▂▃▄▅▆▇█'[Math.max(0, Math.min(7, Math.round(v * 7)))]).join('');

function markdown(r) {
  const a = r.audio, s = r.shots, c = a?.cutsOnBeat;
  return `# Study: ${basename(r.file)}

**The rule:** copy the rhythm and the energy of this film: when it cuts, how long it holds, where it rises, stops and peaks. Never copy its palette, its type or its layout: they are someone else's work. The colours below are here to see how they move, not to reuse.

## Numbers

- ${r.duration.toFixed(1)} s · ${r.width}×${r.height} · ${r.fps.toFixed(2)} fps (read at ${r.analysedFps}) · ${a ? 'sound' : 'no sound'}
- ${r.cuts.length} hard cuts · ${s.count} shots: mean ${s.mean} s, median ${s.median} s, shortest ${s.shortest.seconds} s (at ${s.shortest.at} s), longest ${s.longest.seconds} s (at ${s.longest.at} s)
- cuts per 10 s: ${r.cutsPer10s.join(' · ')}
- energy per second (0-1, motion + loudness): \`${bar(r.energy)}\`
- motion per second: ${r.motion.join(' ')}
${a ? `- loudness per second (dB RMS): ${a.loudness.join(' ')}
- music: ${a.bpm ? `${a.bpm.toFixed(1)} bpm (confidence ${a.confidence})` : 'no steady pulse'}${c ? `; ${c.cuts} of ${c.of} cuts within ${Math.round(c.within * 1000)} ms of a beat (${Math.round((c.cuts / c.of) * 100)} %; by chance ~${Math.round(c.chance * 100)} %): ${c.cuts / c.of > Math.min(0.9, 2 * c.chance) ? 'it cuts on the beat' : 'it cuts free of the beat'}` : ''}
` : ''}
## Beat sheet

| time | what happens |
|---|---|
${r.beatSheet.map((e) => `| ${clock(e.t)} | ${e.what} |`).join('\n')}

## Colour per section (observe the moves: dark to light, one accent, a change at the peak)

${r.sections.map((x) => `- ${clock(x.from)}–${clock(x.to)}: ${x.palette.map((p) => `${p.hex} ${Math.round(p.share * 100)}%`).join(', ')}`).join('\n')}

## Contact sheets (each pair: the last frame before a cut, the first after it)

${r.sheets.length ? r.sheets.map((x) => `- ${x.file}: cuts at ${x.cuts.join(', ')} s`).join('\n') : '- no cuts'}

## Using it

Map its beat sheet onto your treatment: same shot lengths and cut density per stretch, the rise, the stop and the peak at the same proportions of your length. Then design every frame from your own brief and material.
`;
}

export function studyReport({ dir, result: r }) {
  const c = r.audio?.cutsOnBeat;
  return [`study    ${join(dir, 'study.md')} · ${join(dir, 'study.json')}`,
    `cuts     ${r.cuts.length} · shots mean ${r.shots.mean} s, median ${r.shots.median} s · per 10 s ${r.cutsPer10s.join(' ')}`,
    `energy   ${bar(r.energy)}`,
    ...(r.audio ? [`music    ${r.audio.bpm ? `${r.audio.bpm.toFixed(1)} bpm` : 'no steady pulse'}${c ? ` · ${c.cuts} of ${c.of} cuts on a beat (chance ~${Math.round(c.chance * 100)} %)` : ''}`] : []),
    ...r.sheets.map((x) => `sheet    ${x.file}`),
    'rule     copy the rhythm and the energy, never the palette, the type or the layout'].join('\n');
}
