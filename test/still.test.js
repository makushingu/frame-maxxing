import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../src/browser.js';
import { still } from '../src/still.js';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('fm still: a PNG of a page at the frame size, and at given times of its timeline', { skip: !findChrome() && 'no Chrome' }, async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'fm-still-')), '方向');
  mkdirSync(dir, { recursive: true });
  cpSync(join(PKG, 'runtime', 'fm.js'), join(dir, 'fm.js'));
  writeFileSync(join(dir, 'a.html'), '<!doctype html><html><head><script src="fm.js"></script></head><body style="margin:0"><div data-composition-id="k" data-width="640" data-height="360" style="width:640px;height:360px;background:#000"><i id="x" style="position:absolute;left:0;top:0;width:40px;height:40px;background:#fff"></i></div><script>window.__timelines={};const tl=FM.timeline({paused:true});tl.to("#x",{x:600,duration:2});window.__timelines.k=tl;</script></body></html>');
  const out = await still(join(dir, 'a.html'), { at: '0,2' });
  assert.match(out, /a-0\.00s\.png[\s\S]*a-2\.00s\.png/);
  assert.match(out, /640×360/);
  // the white square sits at the left at 0 s and at the right at 2 s: compare the brightness of the two edges
  const bright = (f, x) => Number(spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=40:40:${x}:0,scale=1:1,format=gray`, '-f', 'rawvideo', '-'], { encoding: 'buffer' }).stdout[0]);
  assert.ok(bright(join(dir, 'a-0.00s.png'), 0) > 200 && bright(join(dir, 'a-0.00s.png'), 600) < 50, 'at 0 s the square is on the left');
  assert.ok(bright(join(dir, 'a-2.00s.png'), 600) > 200, 'at 2 s it has moved right');
});

test('fm new: fills a folder that has research in it, refuses one that already holds a film', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'fm-new-')), 'film');
  mkdirSync(join(dir, 'research'), { recursive: true });
  writeFileSync(join(dir, 'research', 'notes.md'), 'keep me');
  const r = spawnSync('node', [join(PKG, 'bin', 'fm.js'), 'new', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(dir, 'index.html')));
  assert.equal(readFileSync(join(dir, 'research', 'notes.md'), 'utf8'), 'keep me');
  const again = spawnSync('node', [join(PKG, 'bin', 'fm.js'), 'new', dir], { encoding: 'utf8' });
  assert.notEqual(again.status, 0);
  assert.match(again.stderr + again.stdout, /already has an index\.html/);
});

test('fm still: a page that registers window.__timelines itself (as the templates do) is still sought', { skip: !findChrome() && 'no Chrome' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-still-shim-'));
  cpSync(join(PKG, 'runtime', 'fm.js'), join(dir, 'fm.js'));
  writeFileSync(join(dir, 'p.html'), '<!doctype html><html data-composition-variables=\'[{"id":"w","type":"number","default":40}]\'><head><script src="fm.js"></script></head><body style="margin:0"><div data-composition-id="k" data-width="640" data-height="360" style="width:640px;height:360px;background:#000"><i id="x" style="position:absolute;left:0;top:0;height:40px;background:#fff"></i></div><script>const V=FM.vars();document.getElementById("x").style.width=V.w+"px";const tl=FM.timeline({paused:true});tl.to("#x",{x:600,duration:2});window.__timelines["k"]=tl;</script></body></html>');
  await still(join(dir, 'p.html'), { at: '2' });
  const bright = (f, x) => Number(spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-vf', `crop=40:40:${x}:0,scale=1:1,format=gray`, '-f', 'rawvideo', '-'], { encoding: 'buffer' }).stdout[0]);
  assert.ok(bright(join(dir, 'p-2.00s.png'), 600) > 200, 'at 2 s the square has moved right (the timeline was found and sought)');
});

test('fm still --scenes: one frame per scene label once it has settled, 4 across a scene named, tiled with --sheet', { skip: !findChrome() && 'no Chrome' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-still-scenes-'));
  cpSync(join(PKG, 'runtime', 'fm.js'), join(dir, 'fm.js'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head><script src="fm.js"></script></head><body style="margin:0"><div data-composition-id="k" data-width="640" data-height="360" style="width:640px;height:360px;background:#000"><i id="x" style="position:absolute;left:0;top:0;width:40px;height:40px;background:#fff"></i></div><script>const tl=FM.timeline({paused:true});tl.addLabel("scene:a",0);tl.to("#x",{x:300,duration:2});tl.addLabel("scene:b",2);tl.to("#x",{x:600,duration:2});window.__timelines.k=tl;</script></body></html>');
  const all = await still(dir, { scenes: true, sheet: true });
  assert.match(all, /scene-01-a-1\.20s\.png[\s\S]*scene-02-b-3\.20s\.png/);
  assert.ok(existsSync(join(dir, '.fm', 'stills', 'scenes.jpg')), 'the contact sheet is written');
  const one = await still(dir, { scenes: 'b' });
  assert.equal((one.match(/scene-\d+-b-/g) || []).length, 4);
  assert.ok(!existsSync(join(dir, '.fm', 'stills', 'scene-01-a-1.20s.png')), 'the previous scene stills are replaced');
  await assert.rejects(still(dir, { scenes: 'zz' }), /no such scene: zz \(scenes: a, b\)/);
});
