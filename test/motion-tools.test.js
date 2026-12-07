// Runtime helpers (springs, seeded random) and `fm qa` on synthetic videos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { qa, renderScenes, report, sheet } from '../src/qa.js';
import { FmError } from '../src/project.js';

globalThis.window = {};
globalThis.document = { querySelector: () => null };
createRequire(import.meta.url)('../runtime/fm.js');
const FM = window.FM;

test('FM.spring starts at 0, ends exactly at 1, and overshoots by about the bounce', () => {
  for (const b of [0, 0.05, 0.1, 0.25]) {
    const e = FM.spring(b);
    assert.equal(e(0), 0);
    assert.equal(e(1), 1);
    let peak = 0;
    for (let p = 0; p <= 1; p += 0.001) peak = Math.max(peak, e(p));
    assert.ok(Math.abs(peak - 1 - b) < 0.01, `bounce ${b}: peak ${peak}`);
    assert.ok(Math.abs(e(0.98) - 1) < 0.01, 'settled near the end');
  }
});

test('FM.springValue is a pure function of time that follows every target', () => {
  const ch = [{ at: 1, to: 100 }, { at: 2, to: 40 }];
  assert.equal(FM.springValue(0, ch, 0.5), 0);
  assert.ok(Math.abs(FM.springValue(0, ch, 1.9, { settle: 0.5 }) - 100) < 1);
  assert.ok(Math.abs(FM.springValue(0, ch, 3, { settle: 0.5 }) - 40) < 0.5);
  assert.equal(FM.springValue(0, ch, 1.4), FM.springValue(0, ch, 1.4));
});

test('FM.random is deterministic per seed', () => {
  const a = FM.random(7), b = FM.random(7), c = FM.random(8);
  const xa = [a(), a(), a()], xb = [b(), b(), b()];
  assert.deepEqual(xa, xb);
  assert.notDeepEqual(xa, [c(), c(), c()]);
  assert.ok(xa.every((x) => x >= 0 && x < 1));
});

test('FM.timeline: yoyo ends where it started, callbacks fire once per stagger group and in time order, jumps still draw the end', () => {
  const o = { v: 0 };
  const tl = FM.timeline().to(o, { v: 10, duration: 1, repeat: 1, yoyo: true, ease: 'none' }, 0);
  tl.seek(1.5); assert.equal(o.v, 5);
  tl.seek(3); assert.equal(o.v, 0, 'an odd number of repeats with yoyo comes back to the start');
  const log = [], items = [{ v: 0 }, { v: 0 }, { v: 0 }];
  const t2 = FM.timeline()
    .call(() => log.push('call 2'), [], 2)
    .call(() => log.push('call 0'), [], 0)
    .to(items, { v: 1, duration: 1, stagger: 0.1, onStart: () => log.push('start'), onComplete: () => log.push('complete') }, 0.5);
  t2.seek(0); assert.deepEqual(log, ['call 0'], 'a call at 0 fires on the first frame');
  t2.seek(3); assert.deepEqual(log, ['call 0', 'start', 'complete', 'call 2'], 'one start and one complete for three targets, in time order');
  const c = { v: 0 };
  let shown = null;
  const t3 = FM.timeline().to(c, { v: 100, duration: 1, ease: 'none', onUpdate: () => { shown = c.v; } }, 0);
  t3.seek(0.5); assert.equal(shown, 50);
  t3.seek(2); assert.equal(shown, 100, 'a seek past the end draws the last state');
  t3.seek(0); assert.equal(shown, 0, 'and back');
});

test('FM.timeline: relative from values, and a timeline extended after it rendered keeps its start values', () => {
  const o = { v: 5 };
  const tl = FM.timeline().from(o, { v: '+=10', duration: 1, ease: 'none' }, 0);
  tl.seek(0); assert.equal(o.v, 15);
  tl.seek(1); assert.equal(o.v, 5);
  const p = { v: 0 }, q = { w: 0 };
  const t2 = FM.timeline().to(p, { v: 10, duration: 1, ease: 'none' }, 0);
  t2.seek(1);
  t2.to(q, { w: 1, duration: 1 }, 2);
  t2.seek(0); assert.equal(p.v, 0);
});

const ff = (args) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]).status, 0);
const has = spawnSync('ffmpeg', ['-version']).status === 0;

test('fm qa finds a single-frame pop, a hard cut and dead time', { skip: !has && 'no ffmpeg' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-qa-'));
  // a moving bar, 1 frame of white at 1.0 s, a cut to a different scene at 2 s, then 1.5 s frozen.
  ff(['-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=4.5', '-f', 'lavfi', '-i', 'color=c=white:s=40x60:r=30:d=4.5', '-filter_complex',
    "[0][1]overlay=x='mod(t*120,320)':y=60:eval=frame:enable='lt(t,2)',drawbox=x=0:y=0:w=320:h=180:c=white:t=fill:enable='between(n,30,30)',drawbox=x=40:y=20:w=240:h=140:c=red:t=fill:enable='gte(t,2)'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, 'a.mp4')]);
  const r = qa(join(dir, 'a.mp4'));
  assert.ok(r.pops.some((p) => Math.abs(p.at - 1) < 0.05), JSON.stringify(r.pops));
  assert.ok(r.cuts.some((c) => Math.abs(c - 2) < 0.05), JSON.stringify(r.cuts));
  assert.ok(r.dead.some((d) => d.from >= 1.9 && d.seconds >= 2), JSON.stringify(r.dead));
});

test('fm qa loop check: a cycle matches, a one-way move does not, a last frame repeating the first is a held frame', { skip: !has && 'no ffmpeg' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-qa-'));
  // overlay re-evaluates x every frame (drawbox does not)
  const moving = (x, out) => ff(['-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30:d=2', '-f', 'lavfi', '-i', 'color=c=white:s=40x60:r=30:d=2',
    '-filter_complex', `[0][1]overlay=x='${x}':y=60:eval=frame`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, out)]);
  moving('140+100*sin(2*PI*t/2)', 'loop.mp4');
  moving('140+100*sin(2*PI*t*30/59)', 'held.mp4');
  moving('t*120', 'oneway.mp4');
  assert.equal(qa(join(dir, 'loop.mp4'), { loop: true }).loop.seamless, true);
  const held = qa(join(dir, 'held.mp4'), { loop: true }).loop;
  assert.ok(held.duplicate && !held.seamless, JSON.stringify(held));
  assert.equal(qa(join(dir, 'oneway.mp4'), { loop: true }).loop.seamless, false);
});

test('fm qa: a film that stands still at the start and never cuts is flagged; a moving one is not', { skip: spawnSync('ffmpeg', ['-version']).status !== 0 && 'no ffmpeg' }, async () => {
  const { qa: runQa } = await import('../src/qa.js');
  const dir = mkdtempSync(join(tmpdir(), 'fm-qa-flat-'));
  // a small square drifting slowly over black for 8 s: the "glow on an empty frame" opening
  const slow = join(dir, 'slow.mp4'), busy = join(dir, 'busy.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black:s=320x180:d=8:r=30', '-vf', "drawbox=x='t*2':y=80:w=12:h=12:color=white:t=fill", '-pix_fmt', 'yuv420p', slow]);
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=8', '-pix_fmt', 'yuv420p', busy]);
  const a = runQa(slow), b = runQa(busy);
  assert.equal(a.opening.flat, true);
  assert.equal(a.flatFilm, true);
  assert.equal(b.opening.flat, false);
  assert.equal(b.flatFilm, false);
  // frame 0 is the poster: the lone mark on black is an empty one, the busy film is not
  assert.equal(a.firstFrame.empty, true);
  assert.equal(b.firstFrame.empty, false);
  // a film that fades up from black: empty at 0, and qa says when the frame fills
  const fade = join(dir, 'fade.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=4', '-vf', 'fade=in:st=0:d=1.5', '-pix_fmt', 'yuv420p', fade]);
  const c = runQa(fade);
  assert.equal(c.firstFrame.empty, true);
  assert.ok(c.firstFrame.contentAt > 0.2 && c.firstFrame.contentAt < 1.6, JSON.stringify(c.firstFrame));
});

test('fm qa --sheet tiles the film at a steady rate and says which seconds each sheet covers', { skip: !has && 'no ffmpeg' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-sheet-'));
  ff(['-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dir, 'a.mp4')]);
  const s = sheet(join(dir, 'a.mp4'), join(dir, 'sheets'), { fps: 4, cols: 4, rows: 3 });
  assert.equal(s.files.length, 2, '20 frames at 12 a sheet');
  assert.deepEqual(s.sheets.map((x) => [x.from, x.to]), [[0, 3], [3, 5]]);
  const again = sheet(join(dir, 'a.mp4'), join(dir, 'sheets'), { fps: 2, cols: 4, rows: 3 });
  assert.equal(again.files.length, 1, 'sheets of an earlier run are replaced, not mixed in');
});

test('fm qa: flashes, black stretches, scene labels against the cuts, loudness and silences', { skip: !has && 'no ffmpeg' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-qa-more-'));
  // 1 s black, then 3 s of test card that strobes white 5 times a second from 2 s; a tone with a 1 s hole at 1.5 s
  ff(['-f', 'lavfi', '-i', 'color=black:s=320x180:r=30:d=1', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=4',
    '-filter_complex', "[0][1]concat=n=2:v=1:a=0,drawbox=x=0:y=0:w=320:h=180:c=white:t=fill:enable='gte(t,2)*lt(mod(n,6),3)'[v];[2]volume=0.5,volume=0:enable='between(t,1.5,2.5)'[a]",
    '-map', '[v]', '-map', '[a]', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(dir, 'a.mp4')]);
  const r = qa(join(dir, 'a.mp4'), { scenes: { 'scene:a': 0, 'scene:b': 1, 'scene:c': 1.5 } });
  assert.ok(r.flashes.perSecond > 3, JSON.stringify(r.flashes));
  assert.ok(r.black.some((x) => x.from === 0 && Math.abs(x.to - 1) < 0.1), JSON.stringify(r.black));
  assert.deepEqual(r.plan.scenes.map((x) => [x.name, x.off]), [['scene:b', 0], ['scene:c', null]]);
  assert.ok(r.sound.lufs < -14 && r.sound.peak < -1 && r.sound.lra != null, JSON.stringify(r.sound));
  assert.ok(r.sound.silences.some((x) => Math.abs(x.from - 1.5) < 0.1 && Math.abs(x.seconds - 1) < 0.1), JSON.stringify(r.sound.silences));
  const text = report(r);
  for (const k of ['luminance flashes', 'black for', 'no cut at scene:c', 'raise the master', 'silent for']) assert.ok(text.includes(k), k);
  // a calm, silent film: no flash, no black, no audio stream; a file that is not a video is an error, not a crash
  ff(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=2', '-pix_fmt', 'yuv420p', join(dir, 'b.mp4')]);
  const b = qa(join(dir, 'b.mp4'));
  assert.equal(b.flashes.perSecond, 0);
  assert.deepEqual([b.black, b.sound], [[], null]);
  assert.match(report(b), /no audio stream/);
  writeFileSync(join(dir, 'bad.mp4'), 'not a video');
  assert.throws(() => qa(join(dir, 'bad.mp4')), FmError);
  ff(['-f', 'lavfi', '-i', 'sine=d=1', join(dir, 'tone.m4a')]);
  assert.throws(() => qa(join(dir, 'tone.m4a')), /no video stream/);
});

test('fm qa reads the scene labels of a render from the render log', () => {
  const om = join(mkdtempSync(join(tmpdir(), 'fm-qa-log-')), '.fm');
  mkdirSync(om);
  writeFileSync(join(om, 'renders.jsonl'), [{ out: '/x/a-v1.mp4', scenes: { 'scene:a': 0 } }, { out: '/x/a-v2.mp4' }, { out: '/x/a-v1.mp4', scenes: { 'scene:a': 0, 'scene:b': 2 } }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  assert.deepEqual(renderScenes(om, '/x/a-v1.mp4'), { 'scene:a': 0, 'scene:b': 2 });
  assert.equal(renderScenes(om, '/x/a-v2.mp4'), null);
  assert.equal(renderScenes(join(om, 'none'), '/x/a-v1.mp4'), null);
});
