import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { findChrome } from '../src/browser.js';
import { hasAudio, loudness } from '../src/audio.js';
import { render } from '../src/render.js';
import { HAS_FFMPEG, luma, makeFilm } from './fixture-film.js';

const skip = (!findChrome() && 'no Chrome') || (!HAS_FFMPEG && 'no ffmpeg');
const probe = (f, what) => spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', `stream=${what}`, '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout.trim().split(',')[0];
const md5s = (f) => spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-f', 'framemd5', '-'], { encoding: 'utf8' }).stdout.split('\n').filter((l) => /^0,/.test(l)).map((l) => l.split(',').pop().trim());

for (const video of ['extract', 'seek']) {
  test(`fm render (video ${video}): frames, picture, footage and sound come out right`, { skip }, async () => {
    const { project, dir } = makeFilm({});
    const out = join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'film.mp4');
    const logs = [];
    await render(project, { video, out, onLog: (l) => logs.push(l) });
    assert.ok(existsSync(out));
    assert.equal(probe(out, 'nb_read_packets'), '60'); // 2 s at 30 fps
    assert.equal(probe(out, 'width'), '320');
    assert.equal(probe(out, 'color_space'), 'bt709');
    // the white square runs right at 100 px per second
    assert.ok(luma(out, 0.0, 0, 100, 40, 40) > 200, 'square at the left at 0 s');
    assert.ok(luma(out, 1.0, 100, 100, 40, 40) > 200, 'square at 100 px at 1 s');
    // the video has no id, shows nothing before 0.5 s and real footage inside its window
    const before = luma(out, 0.2, 160, 0, 160, 90), inside = luma(out, 1.0, 160, 0, 160, 90);
    assert.ok(before < 40, `before its window the footage is hidden (luma ${before})`);
    assert.ok(inside > before + 30, `inside its window the footage is on screen (not black), video ${video}: luma ${inside} vs ${before}`);
    // the sound is the file, wrapped: same loudness
    const wav = join(dir, 'assets', 'sound.wav');
    assert.ok(Math.abs(loudness(out).lufs - loudness(wav).lufs) < 0.5, `${loudness(out).lufs} vs ${loudness(wav).lufs}`);
    assert.ok(logs.some((l) => /sound direct/.test(l)), logs.join('\n'));
  });
}

test('fm render: same source, same bytes of picture (twice in a row)', { skip }, async () => {
  const { project } = makeFilm({ sound: false });
  const o = mkdtempSync(join(tmpdir(), 'fm-out-'));
  await render(project, { out: join(o, 'a.mp4') });
  await render(project, { out: join(o, 'b.mp4') });
  assert.deepEqual(md5s(join(o, 'a.mp4')), md5s(join(o, 'b.mp4')));
  assert.equal(md5s(join(o, 'a.mp4')).length, 60);
});

test('fm render --blur: still one output frame per frame', { skip }, async () => {
  const { project } = makeFilm({ video: false, sound: false });
  const out = join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'blur.mp4');
  await render(project, { blur: 4, out });
  assert.equal(probe(out, 'nb_read_packets'), '60');
  // a square moving 100 px/s is smeared over ~1.7 px per frame at a 180 degree shutter: the edge is no longer a hard step
  assert.ok(luma(out, 1.0, 140, 100, 4, 40) !== 0);
});

test('fm render: a page error stops the render with a message and delivers no file', { skip }, async () => {
  const { project } = makeFilm({ video: false, sound: false, script: 'const real = window.__timelines.film.seek; window.__timelines.film.seek = (t) => { real(t); if (t > 0.5) console.error("scene exploded"); };' });
  const out = join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'bad.mp4');
  await assert.rejects(async () => render(project, { out }), /scene exploded/);
  assert.equal(existsSync(out), false);
  // the escape hatch exists for the day a harmless console.error is not worth fixing
  await render(project, { out, allowPageErrors: true });
  assert.ok(existsSync(out));
});

test('fm render: a missing media file is an error, not a black frame', { skip }, async () => {
  const { project } = makeFilm({ body: '<video id="ghost" src="assets/nope.mp4" data-start="0" data-duration="1" muted></video>', sound: false });
  await assert.rejects(async () => render(project, { out: join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'x.mp4') }), /nope\.mp4/);
});

test('fm render: mov, webm and gif come out with the right codec, size and frame count', { skip }, async () => {
  const { project } = makeFilm({});
  const o = mkdtempSync(join(tmpdir(), 'fm-out-'));
  const want = { mov: ['prores', 'yuv422p10le', true], webm: ['vp9', 'yuv420p', true], gif: ['gif', 'bgra', false] };
  for (const [format, [codec, pix, sound]] of Object.entries(want)) {
    const out = join(o, `film.${format}`);
    await render(project, { format, out });
    assert.equal(probe(out, 'codec_name'), codec, format);
    assert.equal(probe(out, 'pix_fmt'), pix, format);
    assert.equal(probe(out, 'width'), '320', format);
    assert.equal(probe(out, 'nb_read_packets'), '60', format);
    assert.equal(hasAudio(out), sound, `${format} sound`);
    assert.ok(luma(out, 1.0, 100, 100, 40, 40) > 180, `${format}: the square is where it should be at 1 s`);
  }
  await assert.rejects(async () => render(project, { format: 'gif', blur: 4 }), /--blur works with/);
});

test('fm render --transparent: ProRes 4444 / VP9 with real alpha, no sound; see-through where nothing is drawn', { skip }, async () => {
  const { project } = makeFilm({ clear: true, video: false });
  const o = mkdtempSync(join(tmpdir(), 'fm-out-'));
  const warns = [];
  const mov = await render(project, { transparent: true, out: join(o, 'o.mov'), onWarn: (w) => warns.push(w) });
  assert.equal(probe(mov, 'pix_fmt'), 'yuva444p12le');
  assert.equal(hasAudio(mov), false);
  const alpha = (file, x, y) => spawnSync('ffmpeg', ['-v', 'error', '-ss', '1', '-i', file, '-vf', `alphaextract,crop=4:4:${x}:${y},scale=1:1,format=gray`, '-frames:v', '1', '-f', 'rawvideo', '-'], { encoding: 'buffer' }).stdout[0];
  assert.ok(alpha(mov, 300, 10) < 10, 'empty corner is transparent');
  assert.ok(alpha(mov, 118, 118) > 245, 'the square is opaque');
  assert.deepEqual(warns, []);
  const webm = await render(project, { transparent: true, format: 'webm', out: join(o, 'o.webm') });
  assert.equal(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream_tags=alpha_mode', '-of', 'csv=p=0', webm], { encoding: 'utf8' }).stdout.trim(), '1');
  await assert.rejects(async () => render(project, { transparent: true, format: 'mp4' }), /needs a format with alpha/);
});

test('fm render --workers: several browsers give the same film, and the same run repeats exactly', { skip }, async () => {
  // a timeline that remembers what it was asked (the state a first-come worker would otherwise see differently)
  const { project } = makeFilm({ sound: false, script: 'let seen = 0; const real = window.__timelines.film.seek; window.__timelines.film.seek = (t) => { real(t); seen++; document.getElementById("t").textContent = "seen " + (t > 1 ? 1 : 0); };' });
  const o = mkdtempSync(join(tmpdir(), 'fm-out-'));
  await render(project, { workers: 1, out: join(o, 'one.mp4') });
  await render(project, { workers: 2, out: join(o, 'two-a.mp4') });
  await render(project, { workers: 2, out: join(o, 'two-b.mp4') });
  assert.equal(probe(join(o, 'two-a.mp4'), 'nb_read_packets'), '60');
  assert.deepEqual(md5s(join(o, 'two-a.mp4')), md5s(join(o, 'two-b.mp4')), 'same workers, same bytes');
  for (const t of [0.0, 0.5, 1.0, 1.9]) {
    const a = luma(join(o, 'one.mp4'), t, 0, 90, 320, 90), b = luma(join(o, 'two-a.mp4'), t, 0, 90, 320, 90);
    assert.ok(Math.abs(a - b) <= 2, `one browser and two browsers agree at ${t}s (${a} vs ${b})`);
  }
});

test('fm render: a <video> without data-duration plays on (not frozen), and an unmuted clip keeps its own sound', { skip }, async () => {
  const { project, dir } = makeFilm({ video: false, sound: false, body: '<video id="v" src="assets/talk.mp4" data-start="0" style="position:absolute;left:0;top:0;width:160px;height:90px"></video>' });
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', join(dir, 'assets', 'talk.mp4')]);
  const out = join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'talk.mp4');
  await render(project, { out });
  const crop = (t) => spawnSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', out, '-vf', 'crop=160:90:0:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { encoding: 'buffer' }).stdout;
  const a = crop(0.2), b = crop(1.5);
  let d = 0; for (let i = 0; i < a.length; i++) d += Math.abs(a[i] - b[i]);
  assert.ok(d / a.length > 5, `the footage moves between 0.2 s and 1.5 s (mean difference ${(d / a.length).toFixed(1)})`);
  assert.equal(hasAudio(out), true, 'the clip sound is in the film');
});

test('fm render: a process that ends mid-render exits non-zero and leaves no empty file in out/', { skip }, () => {
  const { dir } = makeFilm({ video: false, sound: false });
  const lib = (f) => JSON.stringify(new URL(`../src/${f}`, import.meta.url).href);
  // the process goes away at frame 5 with code 0, as it would if it simply ran out of work: the catch never runs
  const code = `import { render } from ${lib('render.js')}; import { openProject } from ${lib('project.js')};
    await render(openProject(${JSON.stringify(dir)}), { tune: { onFrame: (i) => { if (i === 5) process.exit(); } } });`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: process.env });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /stopped before it finished/);
  assert.deepEqual(readdirSync(join(dir, 'out')), [], 'the claimed placeholder is gone');
});

test('fm render: a long render does not pile up listeners on the encoder', { skip }, async () => {
  // a layer of noise makes every PNG frame far larger than the pipe buffer, so the encoder pushes back on every frame
  const { project } = makeFilm({ video: false, sound: false, body: '<canvas id="nz" width="320" height="180" style="position:absolute;left:0;top:0"></canvas>',
    script: 'const c = document.getElementById("nz").getContext("2d"), d = c.createImageData(320, 180); let s = 7; for (let i = 0; i < d.data.length; i++) d.data[i] = (s = (s * 1103515245 + 12345) & 0x7fffffff) >> 16 & 255; c.putImageData(d, 0, 0);' });
  const warnings = [];
  const onWarning = (w) => warnings.push(w);
  process.on('warning', onWarning);
  try { await render(project, { out: join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'long.mp4'), tune: { shotFormat: 'png' } }); } finally { process.off('warning', onWarning); }
  await new Promise((ok) => setImmediate(ok)); // warnings are emitted on the next tick
  assert.deepEqual(warnings.filter((w) => w.name === 'MaxListenersExceededWarning').map((w) => w.message), []);
});

test('nextOutput: one past the highest version there is, never a gap left by deleted renders', async () => {
  const { nextOutput } = await import('../src/render.js');
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, basename } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'fm-next-'));
  mkdirSync(join(root, 'out'));
  writeFileSync(join(root, 'out', `${basename(root)}-v4.mp4`), '');
  assert.equal(basename(nextOutput({ root }, 'mp4')), `${basename(root)}-v5.mp4`);
  assert.equal(basename(nextOutput({ root }, 'gif')), `${basename(root)}-v6.gif`);
});

test('shutterTimes: the blur shutter never opens across a cut', async () => {
  const { shutterTimes, cutsOf } = await import('../src/render.js');
  const cuts = cutsOf({ 'scene:a': 0, 'scene:b': 1, 'cut:flash': 1.5, other: 0.7 });
  assert.deepEqual(cuts, [1, 1.5]);
  const o = { fps: 30, n: 4, duration: 2, cuts };
  assert.ok(shutterTimes(30, o).every((t) => t >= 1), 'the frame on a cut has nothing of the scene before');
  assert.ok(shutterTimes(29, o).every((t) => t < 1), 'the last frame of a scene has nothing of the next one');
  assert.ok(shutterTimes(15, o).some((t) => t < 0.5) && shutterTimes(15, o).some((t) => t > 0.5), 'elsewhere the shutter is centred on the frame');
  assert.deepEqual(shutterTimes(0, o).every((t) => t >= 0), true);
  assert.deepEqual(shutterTimes(7, { ...o, n: 1 }), [7 / 30]);
});

test('fm render --blur: a hard cut stays hard (no frame blends the two scenes)', { skip }, async () => {
  // black before 1 s, white from 1 s, with a scene label on the cut
  const { project } = makeFilm({ video: false, sound: false, script: 'const tl = window.__timelines.film, real = tl.seek; tl.labels["scene:b"] = 1; tl.seek = (t) => { real(t); document.getElementById("film").style.background = t >= 1 ? "#fff" : "#000"; };' });
  const out = join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'cut.mp4');
  await render(project, { blur: 4, out });
  // (input seeking returns the first frame at or after the time: 1.0 is frame 30, 0.95 frame 29)
  assert.ok(luma(out, 1.0, 200, 150, 40, 20) > 245, `the frame on the cut is all new scene (${luma(out, 1.0, 200, 150, 40, 20)})`);
  assert.ok(luma(out, 0.95, 200, 150, 40, 20) < 10, `the frame before it is all old scene (${luma(out, 0.95, 200, 150, 40, 20)})`);
});

test('fm render: a killed render resumes with the segments it had, and a damaged segment is made again', { skip }, async () => {
  const { project } = makeFilm({ sound: false });
  const o = mkdtempSync(join(tmpdir(), 'fm-out-'));
  const tune = { segment: 0.5 }; // 16-frame segments: 4 of them for 60 frames
  await assert.rejects(render(project, { out: join(o, 'x.mp4'), workers: 1, tune: { ...tune, onFrame: (i) => { if (i === 40) throw new Error('power cut'); } } }), /power cut/);
  const [key] = readdirSync(join(project.om, 'render'));
  const manifest = JSON.parse(readFileSync(join(project.om, 'render', key, 'manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.segments).sort(), ['seg-0000.mp4', 'seg-0001.mp4']);
  assert.match(manifest.segments['seg-0000.mp4'].sha256, /^[0-9a-f]{64}$/);
  // one complete segment is damaged on disk: its hash no longer matches, so it is rendered again
  writeFileSync(join(project.om, 'render', key, 'seg-0001.mp4'), 'garbage');
  const notes = [], logs = [];
  const out = await render(project, { out: join(o, 'resumed.mp4'), workers: 1, tune, onNote: (l) => notes.push(l), onLog: (l) => logs.push(l) });
  assert.ok(notes.some((l) => /resume\s+1 of 4 segments/.test(l)), notes.join('\n'));
  assert.ok(logs.some((l) => /done\s+44 of 60 frames rendered/.test(l)), logs.join('\n'));
  assert.equal(probe(out, 'nb_read_packets'), '60');
  assert.equal(existsSync(join(project.om, 'render', key)), false, 'delivered: the segments are gone');
  await render(project, { out: join(o, 'fresh.mp4'), workers: 1, tune });
  assert.deepEqual(md5s(out), md5s(join(o, 'fresh.mp4')), 'resumed = rendered in one go');
});

// The browsers this test process started (render workers), newest last.
const browsers = () => spawnSync('ps', ['-o', 'pid=,args=', '--ppid', String(process.pid)], { encoding: 'utf8' }).stdout.split('\n').filter((l) => /remote-debugging-pipe/.test(l)).map((l) => Number(l.trim().split(/\s+/)[0]));

test('fm render watchdog: a browser that freezes or dies is replaced and its frames retried', { skip }, async () => {
  const { project } = makeFilm({ sound: false, video: false });
  const o = mkdtempSync(join(tmpdir(), 'fm-out-'));
  for (const sig of ['SIGSTOP', 'SIGKILL']) {
    const warns = [];
    let done = false;
    const out = await render(project, { out: join(o, `${sig}.mp4`), workers: 2, tune: { stallTimeout: 3000, onFrame: (i) => { if (i === 20 && !done) { done = true; process.kill(-browsers()[0], sig); } } }, onWarn: (w) => warns.push(w) });
    assert.equal(probe(out, 'nb_read_packets'), '60', sig);
    assert.ok(warns.some((w) => /browser \d at frame \d+ .*restarted it, retrying frames/.test(w)), `${sig}: ${warns.join('\n')}`);
  }
});

test('fm render watchdog: a page that hangs on a frame fails after the retries, saying where', { skip }, async () => {
  const { project } = makeFilm({ sound: false, video: false, script: 'const real = window.__timelines.film.seek; window.__timelines.film.seek = (t) => { real(t); if (t > 1.5) for (;;); };' });
  const warns = [];
  await assert.rejects(render(project, { out: join(mkdtempSync(join(tmpdir(), 'fm-out-')), 'x.mp4'), workers: 1, tune: { stallTimeout: 2000, retries: 1 }, onWarn: (w) => warns.push(w) }), /failed 2 times at frame 46 \(1\.53s\).*the page hangs there/);
  assert.equal(warns.filter((w) => /restarted it/.test(w)).length, 1);
});

const shell = process.env.FM_HEADLESS_SHELL;
test('fm render with chrome-headless-shell: BeginFrame capture, the same pixels as a screenshot', { skip: skip || (!shell && 'set FM_HEADLESS_SHELL to a chrome-headless-shell') }, async () => {
  const { project } = makeFilm({ sound: false });
  const o = mkdtempSync(join(tmpdir(), 'fm-out-'));
  const logs = [];
  const prev = process.env.FM_CHROME;
  process.env.FM_CHROME = shell;
  try {
    await render(project, { out: join(o, 'bf.mp4'), workers: 1, onLog: (l) => logs.push(l) });
    await render(project, { out: join(o, 'shot.mp4'), workers: 1, tune: { beginFrame: false } });
  } finally { process.env.FM_CHROME = prev; }
  assert.ok(logs.some((l) => /BeginFrame/.test(l)), logs.join('\n'));
  assert.deepEqual(md5s(join(o, 'bf.mp4')), md5s(join(o, 'shot.mp4')));
});
