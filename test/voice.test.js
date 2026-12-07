import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyVoice, argv, charWords, voiceCommand } from '../src/voice.js';
import { findChrome } from '../src/browser.js';
import { sound } from '../src/sound.js';
import { HAS_FFMPEG } from './fixture-film.js';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// a stand-in text-to-speech: ffmpeg writes a tone, the text rides along as metadata
const FAKE = 'ffmpeg -v error -y -f lavfi -i "sine=frequency=220:duration=3" -metadata comment={text} -f wav {out}';

function film(dur = 4) {
  const dir = mkdtempSync(join(tmpdir(), 'fm-voice-'));
  mkdirSync(join(dir, 'vendor'));
  copyFileSync(join(PKG, 'runtime', 'fm.js'), join(dir, 'vendor', 'fm.js'));
  writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><script src="vendor/fm.js"></script></head>
<body><div id="film" data-composition-id="film" data-width="320" data-height="180"></div>
<script>const tl = FM.timeline(); tl.addLabel('scene:a', 0); tl.to({}, { duration: ${dur} }); FM.music({ style: 'ambient' }); window.__timelines = { film: tl };</script>
</body></html>`);
  return dir;
}

test('argv: quotes group words, placeholders are filled inside one argument, nothing is a shell', () => {
  const nasty = `it's "here"; $(touch pwned) && rm -rf /`;
  assert.deepEqual(argv(`tts --say "{text}" -o '{out}' x{text}y`, { text: nasty, out: 'a b.wav' }), ['tts', '--say', nasty, '-o', 'a b.wav', `x${nasty}y`]);
  assert.deepEqual(argv('a "" b', {}), ['a', '', 'b']);
  assert.throws(() => argv('a "b', {}), /unclosed quote/);
});

test('fm voice --cmd: any command, text passed safely; 48 kHz mono at speech loudness, voice.json, <audio id="fm-voice">', { skip: !HAS_FFMPEG && 'no ffmpeg' }, async () => {
  const dir = film(), text = `Hello "world"; $(touch pwned) \`touch pwned2\``;
  const r = await voiceCommand(text, dir, { engine: 'cmd', cmd: FAKE, at: '0.5' });
  assert.match(r, /3\.00s · -1[3-5]\.\d LUFS mono 48 kHz · cmd/);
  assert.ok(!existsSync(join(dir, 'pwned')) && !existsSync('pwned') && !existsSync('pwned2'));
  const wav = join(dir, 'assets', 'voice.wav');
  const info = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=sample_rate,channels', '-of', 'csv=p=0', wav], { encoding: 'utf8' }).stdout.trim();
  assert.equal(info, '48000,1');
  const meta = JSON.parse(readFileSync(join(dir, 'voice.json'), 'utf8'));
  assert.equal(meta.text, text);
  assert.equal(meta.engine, 'cmd');
  assert.equal(meta.file, 'assets/voice.wav');
  assert.equal(meta.at, 0.5);
  assert.ok(Math.abs(meta.duration - 3) < 0.05 && Math.abs(meta.lufs + 14) < 1.5, JSON.stringify(meta));
  await voiceCommand('Again', dir, { cmd: FAKE }); // --cmd alone picks the engine; the tag is updated, not added
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  assert.equal(html.match(/id="fm-voice"/g).length, 1);
  assert.match(html, /<audio id="fm-voice" src="assets\/voice\.wav" data-start="0" data-duration="3"/);
  assert.equal(readFileSync(join(dir, 'voice.json'), 'utf8').includes('Again'), true);
});

test('fm voice: a missing engine, model or key is a clear error and nothing is fetched', async () => {
  const dir = film(), env = { ...process.env };
  try {
    for (const k of ['PIPER_MODEL', 'OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID']) delete process.env[k];
    await assert.rejects(voiceCommand('hi', dir, {}), /PIPER_MODEL/);
    process.env.PIPER_MODEL = '/nope/voice.onnx';
    process.env.PATH = join(dir, 'empty');
    await assert.rejects(voiceCommand('hi', dir, { engine: 'piper' }), /piper not found/);
    await assert.rejects(voiceCommand('hi', dir, { engine: 'openai' }), /\$OPENAI_API_KEY/);
    await assert.rejects(voiceCommand('hi', dir, { engine: 'elevenlabs' }), /\$ELEVENLABS_API_KEY/);
    process.env.ELEVENLABS_API_KEY = 'secret-not-printed';
    await assert.rejects(voiceCommand('hi', dir, { engine: 'elevenlabs' }), (e) => /--voice/.test(e.message) && !e.message.includes('secret'));
    await assert.rejects(voiceCommand('hi', dir, { engine: 'cmd', cmd: 'say {text}' }), /\{out\}/);
    await assert.rejects(voiceCommand('hi', dir, { engine: 'cmd', cmd: 'no-such-tts-binary {out}' }), /no-such-tts-binary not found/);
    await assert.rejects(voiceCommand('hi', dir, { engine: 'say' }), /--engine is one of/);
    await assert.rejects(voiceCommand('', dir, {}), /usage/);
  } finally { process.env = env; }
});

test('applyVoice: inserted after the root, replaced in place, comments ignored', () => {
  const html = '<!-- <audio id="fm-voice" src="old.wav"> -->\n<div data-composition-id="a" data-width="1" data-height="1"></div>';
  const once = applyVoice(html, { src: 'assets/v.wav', start: 0, duration: 2 });
  assert.match(once, /<div data-composition-id="a"[^>]*>\n {2}<audio id="fm-voice" src="assets\/v\.wav" data-start="0" data-duration="2"/);
  assert.equal(applyVoice(once, { src: 'assets/v.wav', start: 1, duration: 2 }).match(/data-start="1"/g).length, 1);
});

test('fm sound: without word timings the music ducks under the voice\'s own speech', { skip: (!findChrome() || !HAS_FFMPEG) && 'no Chrome or ffmpeg' }, async () => {
  const dir = film(4);
  // speech from 1.0 to 2.5 s only
  await voiceCommand('Speak', dir, { cmd: 'ffmpeg -v error -y -f lavfi -i "sine=frequency=200:duration=1.5" -af "adelay=1000,apad=pad_dur=1" -f wav {out}' });
  const project = { root: dir, index: join(dir, 'index.html'), om: join(dir, '.fm') };
  const r = await sound(project, {});
  assert.match(r, /under 1 stretch of speech/);
  const { readWav } = await import('../src/sound.js');
  const w = readWav(join(dir, 'assets', 'sound.wav')), rms = (a, b) => { let e = 0; for (let i = Math.round(a * w.rate); i < Math.round(b * w.rate); i++) e += w.data[i] ** 2; return Math.sqrt(e / ((b - a) * w.rate)); };
  assert.ok(rms(1.4, 2.2) < 0.5 * rms(0.2, 0.8), `music under the speech ${rms(1.4, 2.2)} vs before ${rms(0.2, 0.8)}`);
});

// speech-like: syllable bursts with a high crest (peaks near full scale, a low average), as TTS engines write them
const SPIKY = 'ffmpeg -v error -y -f lavfi -i "aevalsrc=\'0.95*sin(2*PI*180*t)*pow(sin(2*PI*2.5*t),8)*(0.4+0.6*pow(sin(2*PI*37*t),6))\':s=22050:d=4" -f wav {out}';

test('fm voice: a peaky narration is levelled to -14 LUFS for real, its true peak under -1.5 dBTP', { skip: !HAS_FFMPEG && 'no ffmpeg' }, async () => {
  const dir = film();
  await voiceCommand('Peaky', dir, { cmd: SPIKY });
  const { loudness } = await import('../src/audio.js');
  const m = loudness(join(dir, 'assets', 'voice.wav'));
  assert.ok(Math.abs(m.lufs + 14) <= 0.3 && m.peak <= -1.4, JSON.stringify(m));
});

const ESPEAK = spawnSync('espeak-ng', ['--version']).status === 0;
test('fm voice: an espeak-ng line (a 21 dB crest) reaches -14 LUFS, where one-pass loudnorm left it at -17', { skip: (!HAS_FFMPEG || !ESPEAK) && 'no ffmpeg or espeak-ng' }, async () => {
  const dir = film();
  const r = await voiceCommand('Your coding agent now writes the film, the music, the voice and the captions.', dir, { engine: 'cmd', cmd: 'espeak-ng -v en-us -s 150 -w {out} {text}' });
  const { loudness } = await import('../src/audio.js');
  const m = loudness(join(dir, 'assets', 'voice.wav'));
  assert.ok(Math.abs(m.lufs + 14) <= 0.3 && m.peak <= -1.4, `${r}\n${JSON.stringify(m)}`);
});

test('fm render + fm qa, narrated: the film is delivered at -14 LUFS, and qa holds it to the planned mix of bed and voice', { skip: (!findChrome() || !HAS_FFMPEG) && 'no Chrome or ffmpeg' }, async () => {
  const dir = film(4);
  await voiceCommand('Peaky', dir, { cmd: SPIKY, at: '0.25' });
  const project = { root: dir, index: join(dir, 'index.html'), om: join(dir, '.fm') };
  await sound(project, {});
  const { render } = await import('../src/render.js');
  const out = join(dir, 'out', 'film.mp4');
  await render(project, { out });
  const log = JSON.parse(readFileSync(join(dir, '.fm', 'renders.jsonl'), 'utf8').trim().split('\n').at(-1));
  assert.deepEqual(log.tracks.map((t) => t.id).sort(), ['fm-sound', 'fm-voice']);
  const { qa, renderScenes, renderTracks, report } = await import('../src/qa.js');
  const { soundPlan } = await import('../src/sync.js');
  const r = qa(out, { scenes: renderScenes(project.om, out), audioPlan: soundPlan(dir, project.om, null, renderTracks(project.om, out)) });
  assert.ok(Math.abs(r.sound.lufs + 14) <= 0.5 && r.sound.peak <= -1, JSON.stringify(r.sound));
  const text = report(r);
  assert.match(text, /✓ loudness/);
  assert.match(text, /✓ sound vs the planned mix \(sound\.wav \+ voice\.wav\)/);
  assert.doesNotMatch(text, /does not match/);
});

test('charWords: ElevenLabs character times become words, from the first letter\'s start to the last\'s end', () => {
  const t = 'Hi there, you.', ch = [...t], st = ch.map((_, i) => i * 0.1), en = ch.map((_, i) => i * 0.1 + 0.08);
  assert.deepEqual(charWords({ characters: ch, character_start_times_seconds: st, character_end_times_seconds: en }),
    [{ word: 'Hi', start: 0, end: 0.18 }, { word: 'there,', start: 0.3, end: 0.88 }, { word: 'you.', start: 1, end: 1.38 }]);
  assert.equal(charWords(null), null);
  assert.equal(charWords({ characters: ['a'], character_start_times_seconds: [], character_end_times_seconds: [] }), null);
});
