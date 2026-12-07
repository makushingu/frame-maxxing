import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { align, applyCaptions, captionFindings, captionsCommand, cues, readCaptions, readWords, speech, spread, split } from '../src/captions.js';
import { checkSource } from '../src/check.js';
import { findChrome } from '../src/browser.js';
import { readSource, undo } from '../src/project.js';
import { toWav } from '../src/sound.js';
import { HAS_FFMPEG } from './fixture-film.js';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Tones (a voiced, wobbling level) at the given spans over a faint noise floor: speech as far as RMS can tell.
function tones(spans, dur, rate = 48000) {
  const x = new Float32Array(Math.round(dur * rate));
  let s = 7;
  for (let i = 0; i < x.length; i++) x[i] = 0.002 * (((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32) * 2 - 1);
  for (const [a, b] of spans) for (let i = Math.round(a * rate); i < Math.round(b * rate); i++) x[i] += 0.3 * Math.sin(i * 0.06) * (0.6 + 0.4 * Math.sin((i / rate) * 23));
  return x;
}
const SPANS = [[0.3, 1.4], [1.95, 2.6], [3.3, 4.9]];
const TEXT = 'Make the film in code. Point at it. Then the agent changes exactly that spot.';

function film({ width = 1080, height = 1920, dur = 6 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fm-cap-'));
  mkdirSync(join(dir, 'vendor'));
  copyFileSync(join(PKG, 'runtime', 'fm.js'), join(dir, 'vendor', 'fm.js'));
  writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><script src="vendor/fm.js"></script>
<style>html,body{margin:0}#film{position:relative;width:${width}px;height:${height}px;overflow:hidden;background:#123;font-family:sans-serif}</style></head>
<body><div id="film" data-composition-id="film" data-width="${width}" data-height="${height}"></div>
<script>const tl = FM.timeline(); tl.to({}, { duration: ${dur} }); window.__timelines = { film: tl };</script>
</body></html>`);
  return { root: dir, index: join(dir, 'index.html'), om: join(dir, '.fm') };
}

test('speech: spans of a synthetic voice are found within 10 ms, short gaps bridged', () => {
  const sp = speech(tones([...SPANS, [5.2, 5.5], [5.58, 5.9]], 6.2), 48000);
  assert.equal(sp.length, 4, JSON.stringify(sp));
  SPANS.forEach(([a, b], i) => { assert.ok(Math.abs(sp[i].start - a) <= 0.01 && Math.abs(sp[i].end - b) <= 0.01, JSON.stringify(sp[i])); });
  assert.ok(Math.abs(sp[3].start - 5.2) <= 0.01 && Math.abs(sp[3].end - 5.9) <= 0.01, 'an 80 ms gap is inside one span');
});

test('align: each clause lands on its stretch of speech within 80 ms, words in order', () => {
  const w = align(TEXT, speech(tones(SPANS, 5.4), 48000));
  assert.equal(w.length, split(TEXT).length);
  const ends = [['Make', 'code.'], ['Point', 'it.'], ['Then', 'spot.']];
  ends.forEach(([first, last], i) => {
    const a = w.find((x) => x.word === first), b = w.find((x) => x.word === last);
    assert.ok(Math.abs(a.start - SPANS[i][0]) <= 0.08 && Math.abs(b.end - SPANS[i][1]) <= 0.08, `${first}…${last}: ${a.start}–${b.end}`);
  });
  for (let i = 1; i < w.length; i++) assert.ok(w[i].start >= w[i - 1].end - 1e-9 && w[i].end > w[i].start, JSON.stringify(w[i]));
  // longer words take longer
  assert.ok(w.find((x) => x.word === 'exactly').end - w.find((x) => x.word === 'exactly').start > w.find((x) => x.word === 'at').end - w.find((x) => x.word === 'at').start);
});

test('align: a silence inside a clause falls between two words; fewer clauses than spans still fit', () => {
  const w = align('Make the film in code and point at it, then the agent changes exactly that spot.', speech(tones(SPANS, 5.4), 48000));
  const at = (word) => w.find((x) => x.word === word);
  assert.ok(Math.abs(at('it,').end - 2.6) <= 0.08 && Math.abs(at('then').start - 3.3) <= 0.08, JSON.stringify(w));
  assert.ok(!w.some((x) => x.start < 1.9 && x.end > 1.45), 'no word spans the silence 1.4–1.95');
  assert.equal(at('Make').start, 0.3);
  assert.equal(w.at(-1).end, 4.9);
});

test('spread: words over a span by weight, a pause after a full stop', () => {
  const w = spread(split('Hi. Wonderful'), 1, 3);
  assert.equal(w[0].start, 1);
  assert.equal(w[1].end, 3);
  assert.ok(w[1].start - w[0].end > 0.2, 'a breath after "Hi."');
  assert.ok(w[1].end - w[1].start > 3 * (w[0].end - w[0].start));
});

test('cues: at most 5 words and 3 s, a break after punctuation and before a long silence, phrases cut evenly', () => {
  const words = spread(split('one two three four five six seven, eight nine'), 0, 4.5);
  words.push({ word: 'later', start: 6, end: 6.4 });
  const c = cues(words);
  assert.deepEqual(c.map((x) => x.text), ['one two three four', 'five six seven,', 'eight nine', 'later']);
  for (const x of c) assert.ok(x.to - x.from <= 5 && x.end - x.start <= 3.5);
  assert.ok(c[2].end > words[8].end && c[2].end <= 6, 'held a little after its last word, gone before the next');
  for (let i = 1; i < c.length; i++) assert.ok(c[i].start >= c[i - 1].end);
  const slow = cues(spread(split('a b c d'), 0, 8));
  assert.ok(slow.every((x) => x.end - x.start <= 3.5) && slow.length >= 3, JSON.stringify(slow));
});

test('readWords: {w,s,e}, {words:[{word,start,end}]}, segments and whisper.cpp JSON', () => {
  assert.deepEqual(readWords([{ w: 'Hi', s: 0.1, e: 0.4 }]), [{ word: 'Hi', start: 0.1, end: 0.4 }]);
  assert.deepEqual(readWords({ words: [{ word: ' there', start: 1, end: 1.5 }] }), [{ word: 'there', start: 1, end: 1.5 }]);
  assert.equal(readWords({ segments: [{ words: [{ word: 'a', start: 0, end: 1 }] }, { text: 'b c', start: 1, end: 2 }] }).length, 3);
  const cpp = { transcription: [
    { offsets: { from: 0, to: 1200 }, text: ' Hello world', tokens: [{ text: '[_BEG_]', offsets: { from: 0, to: 0 } }, { text: ' Hel', offsets: { from: 0, to: 300 } }, { text: 'lo', offsets: { from: 300, to: 500 } }, { text: ' world', offsets: { from: 600, to: 1200 } }] },
    { offsets: { from: 1500, to: 2500 }, text: ' again now' },
  ] };
  const w = readWords(cpp);
  assert.deepEqual(w.slice(0, 2), [{ word: 'Hello', start: 0, end: 0.5 }, { word: 'world', start: 0.6, end: 1.2 }]);
  assert.deepEqual(w.slice(2).map((x) => x.word), ['again', 'now']);
  assert.equal(w[3].end, 2.5);
  assert.throws(() => readWords({ nothing: 1 }), /no word timings/);
});

test('captionFindings and fm check: a flash, a rush and an overlap are reported', () => {
  const data = { words: [], cues: [{ start: 0, end: 0.5, text: 'Hi' }, { start: 1, end: 2, text: 'This line has far too many letters' }, { start: 1.8, end: 3, text: 'ok then' }] };
  assert.deepEqual(captionFindings(data).map((f) => f.code), ['caption-short', 'caption-fast', 'caption-overlap']);
  const p = film();
  writeFileSync(p.index, applyCaptions(readFileSync(p.index, 'utf8'), data));
  const found = checkSource(p).filter((f) => f.code.startsWith('caption-'));
  assert.equal(found.length, 3);
  assert.equal(found[1].t, 1);
});

test('fm captions: --text --dur writes captions.json and one marked block; a rerun restyles it; undo reverts', async () => {
  const p = film(), before = readFileSync(p.index, 'utf8');
  const r = await captionsCommand(p, { text: TEXT, dur: '5', from: '0.5', style: 'pop' });
  assert.match(r, /15 words in \d cues · style pop · 0\.50s → 5\.50s/);
  const json = JSON.parse(readFileSync(join(p.root, 'captions.json'), 'utf8'));
  assert.equal(json.words[0].start, 0.5);
  assert.deepEqual(readCaptions(readSource(p).html), json);
  await captionsCommand(p, { style: 'karaoke' });
  const html = readSource(p).html;
  assert.equal(html.match(/fm:captions/g).length, 2, 'one block (open and close marker)');
  assert.equal(html.match(/id="fm-cues"/g).length, 1);
  assert.equal(readCaptions(html).style, 'karaoke');
  await assert.rejects(captionsCommand(p, { style: 'neon' }), /--style/);
  undo(p); undo(p);
  assert.equal(readSource(p).html, before);
});

test('fm captions: --text --wav aligns on the file and places the words at --from', { skip: !HAS_FFMPEG && 'no ffmpeg' }, async () => {
  const p = film(), x = tones(SPANS, 5.4), wav = join(p.root, 'v.wav');
  writeFileSync(wav, toWav({ n: x.length, L: x, R: x }));
  const r = await captionsCommand(p, { text: TEXT, wav, from: '1' });
  assert.match(r, /aligned on 3 speech spans/);
  const { words } = readCaptions(readSource(p).html);
  assert.ok(Math.abs(words[0].start - 1.3) <= 0.08 && Math.abs(words.at(-1).end - 5.9) <= 0.08, JSON.stringify([words[0], words.at(-1)]));
});

test('FM.captions: word spans go next → now → past with the timeline time, any seek order; 9:16 safe zone', { skip: !findChrome() && 'no Chrome' }, async () => {
  const { openFilm } = await import('../src/capture.js');
  const p = film();
  const words = [{ word: 'One', start: 1, end: 1.4 }, { word: 'two', start: 1.5, end: 2 }, { word: 'three.', start: 2.1, end: 2.6 }, { word: 'Next', start: 3.5, end: 4 }];
  writeFileSync(p.index, applyCaptions(readFileSync(p.index, 'utf8'), { style: 'box', words, cues: cues(words) }));
  const f = await openFilm(p.index, { video: 'seek' });
  try {
    const state = async (t) => { await f.seek(t); return JSON.parse(await f.evaluate(`JSON.stringify([...document.querySelectorAll('.fm-cap-line.on .fm-w')].map((w) => w.className.replace('fm-w ', '') + ':' + w.style.getPropertyValue('--p')))`)); };
    assert.deepEqual(await state(1.75), ['past:1.000', 'now:0.500', 'next:0.000']);
    assert.deepEqual(await state(0.5), []);
    assert.deepEqual(await state(3.75), ['now:0.500']);
    assert.deepEqual(await state(1.2), ['now:0.500', 'next:0.000', 'next:0.000'], 'seeking backwards gives the same frame');
    assert.deepEqual(await state(2.9), ['past:1.000', 'past:1.000', 'past:1.000'], 'held after the last word');
    await f.seek(1.75);
    const box = JSON.parse(await f.evaluate(`JSON.stringify(document.querySelector('.fm-cap').getBoundingClientRect())`));
    assert.ok(box.bottom <= 1920 * 0.8 + 1 && box.width <= 1080 * 0.9 + 1 && box.left >= 1080 * 0.05 - 1, JSON.stringify(box));
    assert.equal(await f.evaluate(`FM.cue('two')`), 1.5, 'FM.cue reads the same words');
  } finally { await f.close(); }
});

test('fm captions: word times the engine returned (voice.json) are used as they are, placed at the voice\'s --at', { skip: !HAS_FFMPEG && 'no ffmpeg' }, async () => {
  const p = film(), x = tones(SPANS, 5.4), wav = join(p.root, 'v.wav');
  writeFileSync(wav, toWav({ n: x.length, L: x, R: x }));
  const timed = split(TEXT).map((word, i) => ({ word, start: 0.3 + i * 0.3, end: 0.5 + i * 0.3 }));
  writeFileSync(join(p.root, 'voice.json'), JSON.stringify({ text: TEXT, engine: 'elevenlabs', file: 'v.wav', at: 1, words: timed }));
  const r = await captionsCommand(p, {});
  assert.match(r, /timed by elevenlabs/);
  const { words } = readCaptions(readSource(p).html);
  assert.deepEqual(words.map((w) => [w.start, w.end]), timed.map((w) => [Math.round((w.start + 1) * 1000) / 1000, Math.round((w.end + 1) * 1000) / 1000]));
  // another text than the one spoken: the engine's times do not apply, the text is aligned on the sound
  assert.match(await captionsCommand(p, { text: 'Another line, said differently.' }), /aligned on 3 speech spans/);
});
