// fm still — a frame of any HTML page as a PNG: the direction key frames and treatment stills that come
// before (or beside) the project's index.html. With --at, the page's first timeline is sought to that time.
// Same capture path as fm render, so a still is what the render will show.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { capture } from './capture.js';
import { FmError } from './project.js';

// The scenes of a film from its timeline labels (scene:<id>), in order, each with its start and end.
export function sceneSpans(info) {
  const end = Number(info.duration) || 0;
  const list = Object.entries(info.labels || {}).filter(([k]) => k.startsWith('scene:')).map(([k, t]) => ({ id: k.slice(6), t: Number(t) })).sort((a, b) => a.t - b.t);
  return list.map((s, i) => ({ ...s, end: i + 1 < list.length ? list[i + 1].t : end }));
}

// Where to look at a scene: once its entrance has played (60 % in, at most 1.6 s after the cut), or at several
// evenly spread points when one scene is studied (n > 1). Never on the very last frame of the scene.
export function sceneTimes(span, n = 1) {
  const len = Math.max(0, span.end - span.t), last = span.t + Math.max(0, len - 1 / 30);
  if (n <= 1) return [Math.min(last, span.t + Math.min(1.6, len * 0.6))];
  return Array.from({ length: n }, (_, k) => Math.min(last, span.t + len * (k + 0.5) / n));
}

export async function still(input, { at = null, out = null, scenes = null, sheet = false } = {}) {
  let file = resolve(input || '.');
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) throw new FmError(`no such page: ${file}`);
  const html = readFileSync(file, 'utf8');
  const root = /data-composition-id[^>]*>/i.exec(html)?.[0] || '';
  const w = Number(/data-width\s*=\s*["']?(\d+)/i.exec(root)?.[1] || /data-width\s*=\s*["']?(\d+)/i.exec(html)?.[1] || 1920);
  const h = Number(/data-height\s*=\s*["']?(\d+)/i.exec(root)?.[1] || /data-height\s*=\s*["']?(\d+)/i.exec(html)?.[1] || 1080);
  const name = basename(file).replace(/\.html?$/i, '');
  // --scenes: one picture per scene (all of them, or 4 across each scene named), one browser for all of them
  let picked = [];
  const wanted = scenes == null || scenes === false ? null : scenes === true ? [] : String(scenes).split(',').map((s) => s.trim().replace(/^scene:/, '')).filter(Boolean);
  const times = wanted ? (info) => {
    const spans = sceneSpans(info);
    if (!spans.length) throw new FmError('no scene labels in the timeline (tl.addLabel("scene:<id>", t)) — use --at instead');
    const unknown = wanted.filter((id) => !spans.some((s) => s.id === id));
    if (unknown.length) throw new FmError(`no such scene: ${unknown.join(', ')} (scenes: ${spans.map((s) => s.id).join(', ')})`);
    picked = (wanted.length ? spans.filter((s) => wanted.includes(s.id)) : spans).flatMap((s) => sceneTimes(s, wanted.length ? 4 : 1).map((t) => ({ id: s.id, t })));
    return picked.map((p) => p.t);
  } : at == null || at === true ? [null] : String(at).split(',').map(Number);
  let shots;
  try { ({ shots } = await capture(file, { times, size: [w, h], lenient: !wanted })); }
  catch (e) { throw e instanceof FmError ? e : new FmError(`screenshot failed: ${e.message}`); }
  // scene stills go to .fm/stills (replaced each time), never next to index.html
  const dir = wanted ? resolve(out || join(dirname(file), '.fm', 'stills')) : null;
  if (dir) { mkdirSync(dir, { recursive: true }); for (const f of readdirSync(dir)) if (/^scene-.*\.png$|^scenes\.jpg$/.test(f)) unlinkSync(join(dir, f)); }
  const outs = shots.map(({ t, png }, i) => {
    const target = dir ? join(dir, `scene-${String(i + 1).padStart(2, '0')}-${picked[i].id.replace(/[^\w.-]+/g, '_')}-${t.toFixed(2)}s.png`)
      : resolve(out && shots.length === 1 ? out : join(out || dirname(file), `${name}${t == null ? '' : `-${t.toFixed(2)}s`}.png`));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, png);
    return target;
  });
  const lines = [`still    ${outs.join('\n         ')}`];
  if (sheet && outs.length > 1) lines.push(`sheet    ${contactSheet(outs, join(dir || dirname(outs[0]), dir ? 'scenes.jpg' : `${name}-sheet.jpg`), wanted?.length ? 4 : 5)}  (one picture to read: tiles in time order)`);
  lines.push(`         ${w}×${h} — open them and look before showing anyone`);
  return lines.join('\n');
}

// The stills tiled into one JPEG (cols across, 480 px each, in time order): one picture to read instead of many.
function contactSheet(files, target, cols) {
  const tmp = mkdtempSync(join(tmpdir(), 'fm-sheet-'));
  try {
    files.forEach((f, i) => symlinkSync(f, join(tmp, `${String(i).padStart(3, '0')}.png`)));
    const rows = Math.ceil(files.length / cols);
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '1', '-i', join(tmp, '%03d.png'), '-vf', `scale=480:-2,tile=${cols}x${rows}:padding=4:color=white`, '-frames:v', '1', '-q:v', '3', target], { encoding: 'utf8' });
    if (r.status !== 0) throw new FmError(`could not tile the stills: ${(r.stderr || '').trim().split('\n')[0]}`);
    return target;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
