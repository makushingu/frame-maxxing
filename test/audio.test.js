import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkLoudness, ebur128, hasAudio, loudness, encodeAudio } from '../src/audio.js';
import { HAS_FFMPEG } from './fixture-film.js';

const skip = !HAS_FFMPEG && 'no ffmpeg';
const ff = (...a) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]).status, 0);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'fm-audio-'));
  const video = join(dir, 'v.mp4');
  ff('-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=30:d=4', '-pix_fmt', 'yuv420p', video);
  const tone = (name, f, vol, d = 4) => { const p = join(dir, name); ff('-f', 'lavfi', '-i', `sine=frequency=${f}:duration=${d}`, '-af', `volume=${vol}`, '-ar', '48000', '-ac', '2', p); return p; };
  return { dir, video, tone };
}

test('audio: one track from 0 is wrapped as it is — the film is as loud as the file', { skip }, async () => {
  const { dir, tone } = setup();
  const wav = tone('a.wav', 330, 0.3);
  const out = join(dir, 'out.m4a');
  const r = await encodeAudio([{ file: wav, start: 0, duration: 4, mediaStart: 0, rate: 1, volume: 1 }], out, { duration: 4 });
  assert.equal(r.mode, 'direct');
  assert.ok(hasAudio(out));
  const res = checkLoudness(out, [wav]);
  assert.ok(Math.abs(res.lufs - res.source) < 0.3, `${res.lufs} vs ${res.source}`);
});

test('audio: two tracks are summed without averaging (a plain amix would take ~6 dB off each)', { skip }, async () => {
  const { dir, tone } = setup();
  const a = tone('a.wav', 330, 0.3), b = tone('b.wav', 523, 0.3);
  const out = join(dir, 'mix.m4a');
  const r = await encodeAudio([{ file: a, start: 0, duration: 4, mediaStart: 0, rate: 1, volume: 1 }, { file: b, start: 0, duration: 4, mediaStart: 0, rate: 1, volume: 1 }], out, { duration: 4 });
  assert.equal(r.mode, 'mix');
  const alone = loudness(a).lufs, mixed = loudness(out).lufs;
  // two uncorrelated equal tones add 3 dB; averaging would have given -3 dB. Anything above `alone` proves no averaging.
  assert.ok(mixed > alone + 1.5, `mix ${mixed} vs single ${alone}`);
});

test('audio: a track that starts later is delayed, and a quieter data-volume is applied', { skip }, async () => {
  const { dir, tone } = setup();
  const a = tone('a.wav', 330, 0.3, 2);
  const out = join(dir, 'late.wav');
  await encodeAudio([{ file: a, start: 2, duration: 2, mediaStart: 0, rate: 1, volume: 0.5 }], out, { duration: 4, codec: ['-c:a', 'pcm_s16le'] });
  const first = spawnSync('ffmpeg', ['-hide_banner', '-i', out, '-t', '1.5', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const second = spawnSync('ffmpeg', ['-hide_banner', '-ss', '2.2', '-i', out, '-t', '1.5', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  assert.ok(/max_volume: -inf/.test(first) || Number(/max_volume: (-?[\d.]+) dB/.exec(first)[1]) < -60, `the first 1.5 s are silent: ${first}`);
  const peak = (txt) => Number(/max_volume: (-?[\d.]+) dB/.exec(txt)[1]);
  const source = peak(spawnSync('ffmpeg', ['-hide_banner', '-i', a, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' }).stderr);
  assert.ok(Math.abs(peak(second) - (source - 6.02)) < 1, `the delayed half is at half volume: ${peak(second)} dB vs source ${source} dB`);
});

test('audio: no tracks gives a silent film; a loudness mismatch is an error, not a delivery', { skip }, async () => {
  const { dir, tone } = setup();
  const out = join(dir, 'none.m4a');
  assert.equal((await encodeAudio([], out, { duration: 4 })).mode, 'none');
  assert.equal(hasAudio(out), false);
  const quiet = tone('q.wav', 330, 0.05), loud = tone('l.wav', 330, 0.5);
  await encodeAudio([{ file: quiet, start: 0, duration: 4, mediaStart: 0, rate: 1, volume: 1 }], join(dir, 'q.m4a'), { duration: 4 });
  assert.throws(() => checkLoudness(join(dir, 'q.m4a'), [loud]), /LUFS but its source/);
});

test('audio: loudness gives range and true peak, null without an audio stream, and an error when ffmpeg fails', { skip }, () => {
  const { dir, video, tone } = setup();
  const l = loudness(tone('a.wav', 330, 0.3));
  assert.ok(l.lufs < -5 && l.lufs > -60 && l.peak < 0 && l.lra >= 0, JSON.stringify(l));
  assert.equal(loudness(video), null);
  // a stream ffprobe sees but ffmpeg cannot decode: a WAV that claims 0 bits per sample
  const bad = join(dir, 'bad.wav'), wav = Buffer.from(readFileSync(tone('b.wav', 330, 0.3)));
  wav.writeUInt16LE(0, 34);
  writeFileSync(bad, wav);
  assert.ok(hasAudio(bad));
  assert.throws(() => loudness(bad), /could not measure/);
  assert.deepEqual(ebur128('Summary:\n  I: -70.0 LUFS ... Peak: -inf dBFS'), { lufs: -70, lra: null, peak: -Infinity });
  assert.equal(ebur128('Summary:\n  I: -inf LUFS'), null);
});
