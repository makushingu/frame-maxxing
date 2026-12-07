import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fitGrid, onGrid, onsets, sync, syncReport } from '../src/sync.js';
import { qa, report } from '../src/qa.js';

const ff = (...a) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]); assert.equal(r.status, 0, String(r.stderr)); };
const dir = mkdtempSync(join(tmpdir(), 'fm-sync-'));
after(() => rmSync(dir, { recursive: true, force: true }));
// 10 s of 10 ms clicks every half second (120 bpm) over a quiet hum; muxed the way fm render does (AAC, then stream copy)
const wav = join(dir, 'plan.wav'), m4a = join(dir, 'sound.m4a'), pic = join(dir, 'pic.mp4'), film = join(dir, 'film.mp4'), ts = join(dir, 'film.ts');
ff('-f', 'lavfi', '-i', "aevalsrc='0.8*if(lt(mod(t,0.5),0.01),sin(2*PI*1500*t),0)+0.05*sin(2*PI*220*t)':s=48000:d=10", '-ac', '2', wav);
ff('-i', wav, '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', m4a);
ff('-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', pic);
ff('-i', pic, '-i', m4a, '-map', '0:v', '-map', '1:a', '-c', 'copy', film);
ff('-i', film, '-c', 'copy', '-f', 'mpegts', ts); // no edit list: the priming plays

test('sync: onsets of a click track, a least-squares grid through them, hits on a beat, an eighth or off it', () => {
  const x = new Float32Array(48000 * 2);
  for (const t of [0.25, 0.75, 1.25, 1.6]) for (let i = 0; i < 300; i++) x[Math.round(t * 48000) + i] = Math.sin(i);
  assert.deepEqual(onsets(x).map((t) => Math.round(t * 100) / 100), [0.25, 0.75, 1.25, 1.6]);
  const g = fitGrid([0.1, 0.6, 1.1, 1.61, 2.1, 2.35, 2.6, 3.1], 0.52);
  assert.ok(Math.abs(g.period - 0.5) < 0.003 && Math.abs(g.phase - 0.1) < 0.005, JSON.stringify(g));
  assert.deepEqual(onGrid(g, [1.1, 1.35, 1.95], 0.05), { hits: 3, beat: 1, eighth: 1, off: [1.95] });
  // a tempo that speeds up 6 % over 20 s: one straight grid cannot hold it
  const drifting = Array.from({ length: 40 }, (_, n) => 0.5 * n * (1 - 0.0015 * n));
  assert.ok(Math.abs(fitGrid(drifting, 0.5).drift.ms) > 34, 'drift over a frame at 30 fps');
  assert.ok(Math.abs(fitGrid(Array.from({ length: 40 }, (_, n) => 0.5 * n), 0.5).drift.ms) < 1);
});

test('sync: the rendered mp4 sits on the planned soundtrack; the AAC priming is measured and hidden by the edit list', () => {
  const s = sync(film, { fps: 30, soundtrack: wav, hits: [1, 2.25, 3.37] });
  assert.ok(Math.abs(s.grid.bpm - 120) < 0.5 && Math.abs(s.grid.drift.ms) < 5, JSON.stringify(s.grid));
  assert.deepEqual({ beat: s.fit.beat, eighth: s.fit.eighth, off: s.fit.off }, { beat: 1, eighth: 1, off: [3.37] });
  assert.ok(Math.abs(s.offset.samples) <= 2 && s.offset.match > 0.9, JSON.stringify(s.offset));
  assert.ok(s.offset.priming > 900 && s.offset.priming < 1100, `priming ${s.offset.priming}`);
  assert.match(syncReport(s, 30).join('\n'), /✓ sound vs the planned soundtrack.*priming/);
  // a container without the edit list plays the priming: the sound is late by ~1024 samples
  const late = sync(ts, { fps: 30, soundtrack: wav });
  assert.ok(late.offset.samples > 900, JSON.stringify(late.offset));
  assert.match(syncReport(late, 30).join('\n'), /✗ sound vs the planned soundtrack.*late/);
});

test('qa: a render with music reports its beat grid', () => {
  const r = qa(film);
  assert.ok(r.sync?.grid, 'grid measured');
  assert.match(report(r), /beat grid 120/);
});

test('sync: a narrated render is held to the planned mix (bed + voice), and the grid is read on the music stem', async () => {
  const { encodeAudio } = await import('../src/audio.js');
  const { soundPlan } = await import('../src/sync.js');
  const root = join(dir, 'narrated'), assets = join(root, 'assets');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(assets, { recursive: true });
  const bed = join(assets, 'sound.wav'), voice = join(assets, 'voice.wav');
  ff('-i', wav, '-af', 'volume=-18dB', bed); // the click track ducked well under the voice
  ff('-f', 'lavfi', '-i', "aevalsrc='0.9*sin(2*PI*230*t)*pow(sin(2*PI*1.3*t),6)':s=48000:d=9", '-ac', '1', voice); // phrases with gaps
  const tracks = [{ id: 'fm-sound', file: bed, start: 0, duration: 10, mediaStart: 0, rate: 1, volume: 1 }, { id: 'fm-voice', file: voice, start: 0.5, duration: 9, mediaStart: 0, rate: 1, volume: 1 }];
  const snd = join(root, 'mix.m4a'), out = join(root, 'film.mp4');
  await encodeAudio(tracks, snd, { duration: 10, master: { lufs: -14, peak: -1.2 } });
  ff('-i', pic, '-i', snd, '-map', '0:v', '-map', '1:a', '-c', 'copy', out);
  // as the old check saw it: the soundtrack alone
  const alone = sync(out, { fps: 30, soundtrack: bed });
  assert.ok(alone.offset.match < 0.5, `the bed alone does not match a voiced mix: ${alone.offset.match}`);
  assert.equal(soundPlan(root, join(root, '.fm'), null, [tracks[0]]).mix, null, 'only the soundtrack mixed: held to it as before');
  const plan = soundPlan(root, join(root, '.fm'), null, tracks.map((t) => ({ ...t, file: t.file.slice(root.length + 1) })));
  assert.equal(plan.mix.length, 2);
  const s = sync(out, { fps: 30, ...plan });
  assert.ok(s.offset.mixed && s.offset.match > 0.9 && Math.abs(s.offset.samples) <= 2, JSON.stringify(s.offset));
  assert.ok(s.grid && Math.abs(s.grid.bpm - 120) < 0.5 && s.grid.stem === bed, JSON.stringify(s.grid));
  const text = syncReport(s, 30).join('\n');
  assert.match(text, /beat grid 120(\.\d+)? bpm on the music stem sound\.wav/);
  assert.match(text, /✓ sound vs the planned mix \(sound\.wav \+ voice\.wav\)/);
});
