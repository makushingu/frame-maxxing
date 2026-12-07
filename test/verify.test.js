import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findChrome } from '../src/browser.js';
import { decodePng } from '../src/check.js';
import { compare, encodePng, report, sampleFrames, verify } from '../src/verify.js';
import { HAS_FFMPEG, makeFilm } from './fixture-film.js';

const skip = (!findChrome() && 'no Chrome') || (!HAS_FFMPEG && 'no ffmpeg');

test('sampleFrames: spread over the film, plus either side of every cut, inside the film', () => {
  const f = sampleFrames(60, 30, [1, 1.9, 1.99], 4);
  for (const want of [0, 20, 39, 59, 29, 30, 31, 56, 57, 58]) assert.ok(f.includes(want), `${want} in ${f}`);
  assert.ok(f.every((x) => x >= 0 && x < 60));
  assert.deepEqual(f, [...new Set(f)].sort((a, b) => a - b));
});

test('encodePng / compare: what is written reads back, and differences are measured', () => {
  const px = Buffer.alloc(3 * 2 * 4, 200);
  const img = decodePng(encodePng(3, 2, px));
  assert.deepEqual([img.width, img.height], [3, 2]);
  assert.ok(img.px.equals(px));
  const other = Buffer.from(px); other[0] = 210;
  const d = compare(img, { width: 3, height: 2, px: other });
  assert.equal(d.max, 10);
  assert.ok(Math.abs(d.changed - 1 / 6) < 1e-9);
  assert.deepEqual(compare(img, img), { max: 0, mean: 0, changed: 0 });
});

test('fm verify: a film that is a function of time passes', { skip }, async () => {
  const { project } = makeFilm({});
  const r = await verify(project, { frames: 6 });
  assert.equal(r.ok, true, report(r));
  assert.deepEqual(r.passes.map((p) => p.name), ['shuffled order', 'after reload', 'second browser']);
  assert.match(report(r), /deterministic: every sampled frame/);
});

test('fm verify: a film that reads Math.random fails, with the frames, diff pictures and the likely cause', { skip }, async () => {
  const { project } = makeFilm({ video: false, sound: false, script: 'const real = window.__timelines.film.seek; window.__timelines.film.seek = (t) => { real(t); document.getElementById("t").style.transform = "translateX(" + Math.round(Math.random() * 200) + "px)"; };' });
  const r = await verify(project, { frames: 4 });
  assert.equal(r.ok, false);
  const bad = r.passes.flatMap((p) => p.diffs);
  assert.ok(bad.length >= 3, report(r));
  assert.ok(bad.every((d) => d.max > 2 && existsSync(d.diff)));
  assert.ok(readdirSync(join(project.om, 'verify')).some((n) => /-in-order\.png$/.test(n)));
  assert.ok(decodePng(readFileSync(bad[0].diff)).width === 320);
  assert.ok(r.causes.some((c) => c.code === 'random'));
  assert.match(report(r, { root: project.root }), /NOT deterministic[\s\S]*likely: index\.html:\d+ +random/);
});
