import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { complement, cut, edl, fillerRanges, framing, parseRanges, PRESETS, probe, readWords, remap, timemap, tidy } from '../src/cut.js';
import { HAS_FFMPEG } from './fixture-film.js';

const skip = !HAS_FFMPEG && 'no ffmpeg';
const ff = (...a) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]).status, 0);
const dir = mkdtempSync(join(tmpdir(), 'fm-cut-'));
let media = null;

// 6 s of testsrc over a 440 Hz tone that is silent from 1.5 to 2.5 s and from 4 to 4.6 s; and the same picture mute.
function fixture() {
  if (media) return media;
  const talk = join(dir, 'talk.mp4'), mute = join(dir, 'mute.mp4');
  ff('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=6', '-f', 'lavfi', '-i', "sine=f=440:d=6,volume='if(between(t,1.5,2.5)+between(t,4,4.6),0,0.5)':eval=frame",
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', talk);
  ff('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', mute);
  return (media = { talk, mute });
}
const length = (f, s = 'v') => Number(spawnSync('ffprobe', ['-v', 'error', '-select_streams', `${s}:0`, '-show_entries', 'stream=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' }).stdout);

test('cut: ranges parse (seconds and m:ss), merge, and invert', () => {
  assert.deepEqual(parseRanges('0-3.2, 1:05-1:09.5, 100-', 120), [[0, 3.2], [65, 69.5], [100, 120]]);
  assert.throws(() => parseRanges('5-2', 10), /bad range/);
  assert.deepEqual(tidy([[3, 4], [0, 1], [1.02, 2], [9, 12]], 10, 0.05), [[0, 2], [3, 4], [9, 10]]);
  assert.deepEqual(complement([[1, 2], [5, 6]], 8), [[0, 1], [2, 5], [6, 8]]);
});

test('cut: the timemap maps old time to new, snaps removed time to the join, and writes as an EDL', () => {
  const map = timemap([[0, 2], [3, 5]], '/x/a.mp4', 6);
  assert.equal(map.duration, 4);
  assert.equal(remap(1, map), 1);
  assert.equal(remap(4.5, map), 3.5);
  assert.equal(remap(2.5, map), 2); // inside the cut: lands on the join
  assert.equal(remap(5.5, map.segments), null);
  const e = edl(map, 30, 'a.cut.mp4');
  assert.match(e, /^001 {2}AX {7}AV {4}C {8}00:00:00:00 00:00:02:00 00:00:00:00 00:00:02:00$/m);
  assert.match(e, /^002 .* 00:00:03:00 00:00:05:00 00:00:02:00 00:00:04:00$/m);
});

test('cut: word timings in every shape; fillers (and phrases) dropped with the pause after them', () => {
  const p = (name, j) => { const f = join(dir, name); writeFileSync(f, JSON.stringify(j)); return f; };
  const plain = readWords(p('w1.json', [{ w: 'So', s: 0, e: 0.3 }, { w: 'um,', s: 0.5, e: 0.8 }, { w: 'you', s: 1.2, e: 1.4 }, { w: 'know', s: 1.4, e: 1.6 }, { w: 'it', s: 1.7, e: 1.9 }]));
  assert.equal(readWords(p('w2.json', { words: [{ word: ' Hi', start: 0, end: 0.2 }] }))[0].w, 'Hi');
  assert.equal(readWords(p('w3.json', { segments: [{ words: [{ word: 'a', start: 1, end: 2 }] }] }))[0].s, 1);
  assert.deepEqual(readWords(p('w4.json', { transcription: [{ text: ' Euh', offsets: { from: 500, to: 900 } }] })), [{ w: 'Euh', s: 0.5, e: 0.9 }]);
  assert.throws(() => readWords(p('w5.json', { segments: [{ text: 'no words' }] })), /no word timings/);
  const { ranges, found } = fillerRanges(plain, 'um,you know', 0.05);
  assert.deepEqual(found, ['um,', 'you know']);
  assert.deepEqual(ranges, [[0.5, 1.15], [1.2, 1.65]]);
});

test('cut: framing crops around the focus or pads on a blurred copy', () => {
  const src = { width: 1920, height: 1080 };
  assert.deepEqual(framing(src, { aspect: [9, 16], focus: [0, 0.5] }), { w: 606, h: 1080, chain: 'crop=606:1080:0:0,setsar=1' });
  assert.match(framing(src, { size: PRESETS.tiktok.size, focus: [1, 0.5] }).chain, /^crop=606:1080:1314:0,scale=1080:1920/);
  const b = framing(src, { aspect: [9, 16], blur: true });
  assert.deepEqual([b.w, b.h], [1080, 1920]);
  assert.match(b.chain, /boxblur.*overlay/);
});

test('cut silences: the plan writes nothing; the render drops the gaps, keeps the sound in step, writes EDL and timemap', { skip }, async () => {
  const { talk } = fixture();
  const plan = await cut('silences', talk, { plan: true, json: true });
  assert.equal(plan.keep.length, 3);
  assert.ok(plan.keep[0][1] > 1.5 && plan.keep[0][1] < 1.65 && plan.keep[1][0] > 2.35 && plan.keep[1][0] < 2.5, JSON.stringify(plan.keep));
  assert.ok(Math.abs(plan.duration - 4.73) < 0.1, `${plan.duration}`);
  assert.equal(plan.out, undefined);
  assert.equal(existsSync(join(dir, 'talk.cut.mp4')), false);
  const out = join(dir, 'short.mp4');
  const r = await cut('silences', talk, { o: out, json: true });
  assert.ok(Math.abs(length(out) - r.duration) < 0.05, `video ${length(out)} vs plan ${r.duration}`);
  assert.ok(Math.abs(length(out, 'a') - r.duration) < 0.1, `audio ${length(out, 'a')}`);
  assert.equal(existsSync(out + '.part'), false);
  assert.equal(JSON.parse(readFileSync(join(dir, 'short.timemap.json'), 'utf8')).segments.length, 3);
  assert.match(readFileSync(join(dir, 'short.edl'), 'utf8'), /^003 /m);
});

test('cut segments + preset: one pass to 1080×1920 with a blurred background, normalised loudness', { skip }, async () => {
  const { talk } = fixture();
  const out = join(dir, 'seg.mp4');
  const r = await cut('segments', talk, { drop: '1-2,3-4', preset: 'shorts', 'blur-bg': true, o: out, json: true });
  assert.deepEqual(r.keep, [[0, 1], [2, 3], [4, 6]]);
  assert.deepEqual(probe(out).width, 1080);
  assert.deepEqual(probe(out).height, 1920);
  assert.ok(Math.abs(length(out) - 4) < 0.05);
});

test('cut: clear errors — no audio for silences, nothing left, bad flags', { skip }, async () => {
  const { talk, mute } = fixture();
  await assert.rejects(cut('silences', mute, { plan: true }), /no audio stream/);
  await assert.rejects(cut('silences', talk, { plan: true, db: '0' }), /nothing left/);
  await assert.rejects(cut('segments', talk, { plan: true }), /either --keep/);
  await assert.rejects(cut('fit', talk, { plan: true }), /--aspect/);
  await assert.rejects(cut('fit', talk, { aspect: '9:16', preset: 'vine', plan: true }), /unknown preset/);
  await assert.rejects(cut('nope', talk, {}), /usage: fm cut/);
  const fit = await cut('fit', mute, { aspect: '1:1', plan: true, json: true }); // no sound is fine when nothing listens to it
  assert.deepEqual(fit.size, [180, 180]);
});
