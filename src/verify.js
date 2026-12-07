// fm verify — proof that the film is a function of time and nothing else: sample frames rendered in order, in a shuffled
// order, after a reload and in a second browser must be the same pixels. Every difference is written out as pictures.
// A difference of at most `tolerance` levels (default 2 of 255) is Chrome's rasterizer rounding a few edge pixels
// differently with what it painted before: counted, not failed.
// Same capture path as fm render (frames from images, no paint wait, BeginFrame where the browser has it), PNG pictures.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import zlib from 'node:zlib';
import { openFilm } from './capture.js';
import { checkSource, decodePng } from './check.js';
import { FmError, readSource, rootNumber } from './project.js';
import { cutsOf, footage, listMedia } from './render.js';

// The frames to compare: n spread over the film, and the frames either side of every cut.
export function sampleFrames(total, fps, cuts, n = 12) {
  const set = new Set(Array.from({ length: n }, (_, k) => Math.round((k * (total - 1)) / Math.max(1, n - 1))));
  for (const c of cuts) for (const d of [-1, 0, 1]) set.add(Math.round(c * fps) + d);
  return [...set].filter((f) => f >= 0 && f < total).sort((a, b) => a - b);
}

// A seeded shuffle: the same order on every run, so a failure repeats.
const shuffle = (list, seed = 7) => {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; const j = seed % (i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

// How two decoded frames differ: the largest channel difference, the mean over all channels, the share of pixels touched.
export function compare(a, b) {
  if (a.width !== b.width || a.height !== b.height) return { max: 255, mean: 255, changed: 1 };
  let max = 0, sum = 0, changed = 0;
  for (let i = 0; i < a.px.length; i += 4) {
    let m = 0;
    for (let c = 0; c < 4; c++) { const d = Math.abs(a.px[i + c] - b.px[i + c]); sum += d; if (d > m) m = d; }
    if (m) { changed++; if (m > max) max = m; }
  }
  return { max, mean: sum / a.px.length, changed: changed / (a.px.length / 4) };
}

// An 8-bit RGBA PNG.
export function encodePng(width, height, rgba) {
  const row = width * 4, raw = Buffer.alloc((row + 1) * height); // filter byte 0 (none) on every row
  for (let y = 0; y < height; y++) rgba.copy(raw, y * (row + 1) + 1, y * row, (y + 1) * row);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), n = Buffer.alloc(4), crc = Buffer.alloc(4);
    n.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([n, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// The difference as a picture: black where equal, 8x brighter where the two differ.
const diffPng = (a, b) => {
  const px = Buffer.alloc(a.px.length);
  for (let i = 0; i < px.length; i += 4) { for (let c = 0; c < 3; c++) px[i + c] = Math.min(255, Math.abs(a.px[i + c] - b.px[i + c]) * 8); px[i + 3] = 255; }
  return encodePng(a.width, a.height, px);
};

export async function verify(project, { frames: n = 12, fps, tolerance = 2, onLog = () => {} } = {}) {
  fps = Number(fps || rootNumber(readSource(project).html, 'fps') || 30);
  const open = () => openFilm(project.index, { video: 'extract', paintWaits: 0, shotFormat: 'png', beginFrame: true, onLog });
  const dir = join(project.om, 'verify');
  rmSync(dir, { recursive: true, force: true });
  const films = [await open()];
  try {
    const [a] = films, { duration, labels } = a.info, total = Math.round(duration * fps);
    if (!(total > 0)) throw new FmError('the composition has zero length');
    const list = sampleFrames(total, fps, cutsOf(labels), n);
    const clips = await footage(project, await listMedia(a), { duration, onLog });
    const hand = async (f) => { for (const [id, table] of clips) await f.setFrames(id, table); };
    const grab = async (f, order) => { const got = new Map(); for (const i of order) { await f.seek(i / fps); got.set(i, await f.shot()); } return got; };
    await hand(a);
    onLog(`verify   ${list.length} frames, in order`);
    const ref = await grab(a, list);
    const passes = [['shuffled order', await grab(a, shuffle(list))]];
    await a.reload(); await hand(a);
    passes.push(['after reload', await grab(a, list)]);
    const b = await open();
    films.push(b); await hand(b);
    passes.push(['second browser', await grab(b, list.slice().reverse())]);

    const r = { fps, tolerance, frames: list, passes: [], errors: [...new Set(films.flatMap((f) => f.errors))] };
    for (const [name, got] of passes) {
      const diffs = [];
      let near = 0;
      for (const i of list) {
        if (ref.get(i).equals(got.get(i))) continue; // the same bytes: the same pixels
        const x = decodePng(ref.get(i)), y = decodePng(got.get(i)), d = compare(x, y);
        if (d.max <= tolerance) { near += d.max > 0; continue; }
        mkdirSync(dir, { recursive: true });
        const base = join(dir, `f${String(i).padStart(5, '0')}`), tag = name.replace(/\W+/g, '-');
        writeFileSync(`${base}-in-order.png`, ref.get(i));
        writeFileSync(`${base}-${tag}.png`, got.get(i));
        writeFileSync(`${base}-${tag}-diff.png`, diffPng(x, y));
        diffs.push({ frame: i, t: Math.round((i / fps) * 1000) / 1000, max: d.max, mean: d.mean, changed: d.changed, diff: `${base}-${tag}-diff.png` });
      }
      r.passes.push({ name, diffs, near });
    }
    r.ok = !r.errors.length && r.passes.every((p) => !p.diffs.length);
    // the usual reasons, read from the source without a browser
    if (!r.ok) r.causes = checkSource(project).filter((f) => ['random', 'clock', 'raf', 'interval', 'css-transition', 'infinite-repeat'].includes(f.code));
    return r;
  } finally { await Promise.all(films.map((f) => f.close({ fast: true }))); }
}

export function report(r, { root = '.' } = {}) {
  const lines = [`verify   ${r.frames.length} frames (spread + either side of each cut), each compared with the same frame rendered in order`];
  for (const p of r.passes) {
    if (!p.diffs.length) { lines.push(`✓ ${p.name.padEnd(15)} ${r.frames.length}/${r.frames.length} identical${p.near ? ` (${p.near} within ±${r.tolerance} levels: rasterizer rounding)` : ''}`); continue; }
    lines.push(`✗ ${p.name.padEnd(15)} ${p.diffs.length} of ${r.frames.length} differ`);
    for (const d of p.diffs) lines.push(`    ${d.t.toFixed(2)}s (frame ${d.frame})  max ${d.max}  mean ${d.mean.toFixed(3)}  ${(d.changed * 100).toFixed(2)}% of pixels  ${relative(root, d.diff)}`);
  }
  for (const e of r.errors) lines.push(`✗ page error     ${e}`);
  if (r.ok) lines.push('deterministic: every sampled frame is the same pixels however it is reached');
  else {
    lines.push('NOT deterministic: a frame depends on what came before, on the clock or on the browser — the render can differ from what you checked');
    for (const c of r.causes || []) lines.push(`    likely: index.html:${c.line}  ${c.code}  ${c.message}`);
  }
  return lines.join('\n');
}
