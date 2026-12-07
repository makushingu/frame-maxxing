// fm captions: word timings (a transcript file, or text aligned on the narration's speech) grouped into cues, written
// to captions.json and to <script id="fm-cues"> where FM.captions draws them; each word's state is a function of time.
import { existsSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { levels, pcm } from './media.js';
import { FmError, num, readJson, readSource, writeSource } from './project.js';

const r3 = (x) => Math.round(x * 1000) / 1000;
export const STYLES = ['box', 'pop', 'karaoke'];

// ---------- speech ----------
// Speech spans [{ start, end }] of a mono signal: RMS in 10 ms windows against a threshold set from the file's own floor
// and peak (so a quiet take and a hot one read alike); gaps under `bridge` s are merged, blips under 60 ms dropped.
export function speech(data, rate, { bridge = 0.12 } = {}) {
  const w = Math.round(rate / 100), lv = levels(data, w, 1e-18), n = lv.length;
  if (!n) return [];
  const sorted = Float64Array.from(lv).sort(), q = (x) => sorted[Math.min(n - 1, Math.floor(x * n))];
  const floor = q(0.05), peak = q(0.98), thr = Math.max(floor + 0.35 * (peak - floor), peak - 40);
  const spans = [];
  for (let k = 0; k < n; k++) {
    if (lv[k] < thr) continue;
    const s = (k * w) / rate, e = ((k + 1) * w) / rate, last = spans.at(-1);
    if (last && s - last.end < bridge) last.end = e; else spans.push({ start: s, end: e });
  }
  return spans.filter((s) => s.end - s.start >= 0.06).map((s) => ({ start: r3(s.start), end: r3(s.end) }));
}

// ---------- words ----------
export const split = (text) => String(text).trim().split(/\s+/).filter(Boolean);
// how long a word takes to say, in letters: each letter, plus half for each vowel (syllables stretch)
const weight = (w) => { const d = w.normalize('NFD'); return Math.max(1, (d.match(/[\p{L}\p{N}]/gu) || []).length + 0.5 * (d.match(/[aeiouy]/gi) || []).length); };
// the breath after a word, in the same letters: sentence ends are longer than commas
const pauseOf = (w) => (/[.!?…]["')\]»]*$/.test(w) ? 3 : /[,;:—–]["')\]»]*$/.test(w) ? 1.5 : 0);

// Words laid over [a, b] by weight, a pause after punctuation (not after the last word).
export function spread(tokens, a, b) {
  const ws = tokens.map(weight), ps = tokens.map((t, i) => (i < tokens.length - 1 ? pauseOf(t) : 0));
  const k = (b - a) / (ws.reduce((x, y) => x + y, 0) + ps.reduce((x, y) => x + y, 0) || 1);
  let x = 0;
  return tokens.map((word, i) => { const start = a + x * k; x += ws[i]; const end = i === tokens.length - 1 ? b : a + x * k; x += ps[i]; return { word, start, end }; });
}

// Text aligned on speech spans. Clause ends (punctuation) are matched to the silences between spans by a monotone
// alignment (cost: where each falls as a share of the speech, plus a price for a clause end without a silence or a long
// silence inside a clause); between matched anchors the words share the speech time by weight, and every remaining
// silence is moved onto the nearest word boundary.
export function align(text, spans) {
  const tok = split(text);
  if (!tok.length) throw new FmError('no words to align');
  if (!spans.length) throw new FmError('no speech found in the voice file');
  const K = spans.length, cum = [0];
  for (const s of spans) cum.push(cum.at(-1) + s.end - s.start);
  const S = cum[K], wts = tok.map(weight), W = wts.reduce((a, b) => a + b, 0);
  const bounds = []; // clause ends: token index, share of the words said by then, strength
  for (let i = 0, acc = 0; i < tok.length - 1; i++) { acc += wts[i]; if (pauseOf(tok[i])) bounds.push({ i, f: acc / W, p: pauseOf(tok[i]) }); }
  const gaps = spans.slice(1).map((s, j) => ({ j, f: cum[j + 1] / S, len: s.start - spans[j].end }));
  const m = bounds.length, g = gaps.length, D = Array.from({ length: m + 1 }, () => new Float64Array(g + 1).fill(Infinity)), how = Array.from({ length: m + 1 }, () => new Int8Array(g + 1));
  const skipB = (b) => (b.p >= 3 ? 0.25 : 0.1), skipG = (x) => 0.05 + 0.4 * Math.min(1, x.len);
  D[0][0] = 0;
  for (let a = 0; a <= m; a++) for (let c = 0; c <= g; c++) {
    if (a && c) { const v = D[a - 1][c - 1] + 3 * Math.abs(bounds[a - 1].f - gaps[c - 1].f); if (v < D[a][c]) { D[a][c] = v; how[a][c] = 1; } }
    if (a) { const v = D[a - 1][c] + skipB(bounds[a - 1]); if (v < D[a][c]) { D[a][c] = v; how[a][c] = 2; } }
    if (c) { const v = D[a][c - 1] + skipG(gaps[c - 1]); if (v < D[a][c]) { D[a][c] = v; how[a][c] = 3; } }
  }
  const anchors = [], loose = []; // [token index ending the stretch, speech time there]; silences inside a stretch
  for (let a = m, c = g; a || c;) {
    const h = how[a][c];
    if (h === 1) anchors.unshift([bounds[a - 1].i, cum[gaps[c - 1].j + 1]]);
    if (h === 3) loose.push(cum[gaps[c - 1].j + 1]);
    if (h !== 3) a--;
    if (h !== 2) c--;
  }
  anchors.push([tok.length - 1, S]);
  const words = [];
  let from = 0, t0 = 0;
  for (const [i, t1] of anchors) { words.push(...spread(tok.slice(from, i + 1), t0, t1)); from = i + 1; t0 = t1; }
  const off = (i, P) => Math.abs((words[i].end + words[i + 1].start) / 2 - P);
  for (const P of loose) { // a silence the clauses did not claim falls between the two words nearest it
    let b = 0;
    for (let i = 1; i < words.length - 1; i++) if (off(i, P) < off(b, P)) b = i;
    if (words.length > 1 && P > words[b].start && P < words[b + 1].end) { words[b].end = P; words[b + 1].start = P; }
  }
  // speech time → file time; a word ending on a silence ends before it, one starting there starts after it
  const real = (x, end) => { let j = 0; while (j < K - 1 && (end ? x > cum[j + 1] + 1e-9 : x >= cum[j + 1] - 1e-9)) j++; return spans[j].start + x - cum[j]; };
  return words.map((w) => ({ word: w.word, start: r3(real(w.start, false)), end: r3(real(w.end, true)) }));
}

// Word timings from a file: [{ w, s, e }], { words: [{ word, start, end }] }, { segments: [{ words }] } (Whisper,
// WhisperX) or whisper.cpp's JSON ({ transcription: [{ offsets: { from, to } (ms), text, tokens? }] }).
export function readWords(j) {
  const out = [];
  if (Array.isArray(j?.transcription)) {
    for (const s of j.transcription) {
      const toks = (s.tokens || []).filter((t) => t.text && t.offsets && !/^\s*(\[_?[A-Z]+_?[^\]]*\]|<\|[^|]*\|>)\s*$/.test(t.text));
      if (!toks.length) { out.push(...spread(split(s.text || ''), s.offsets.from / 1000, s.offsets.to / 1000)); continue; }
      toks.forEach((t, k) => { // a token without a leading space continues the word before it
        const a = t.offsets.from / 1000, b = t.offsets.to / 1000;
        if (k && !/^\s/.test(t.text) && out.length) { out.at(-1).word += t.text.trim(); out.at(-1).end = b; } else out.push({ word: t.text.trim(), start: a, end: b });
      });
    }
  } else {
    const list = Array.isArray(j) ? j : j?.words || (j?.segments || []).flatMap((s) => s.words || (s.text ? spread(split(s.text), s.start, s.end) : []));
    for (const w of list) out.push({ word: String(w.w ?? w.word ?? w.text ?? '').trim(), start: +(w.s ?? w.start), end: +(w.e ?? w.end) });
  }
  const words = out.filter((w) => w.word && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start).map((w) => ({ word: w.word, start: r3(w.start), end: r3(w.end) }));
  if (!words.length) throw new FmError('no word timings found — expected [{ w, s, e }], { words: [{ word, start, end }] } or whisper.cpp JSON');
  return words.sort((a, b) => a.start - b.start);
}

// ---------- cues ----------
// Words grouped into what is on screen at once: phrases end at punctuation or a silence over `gap` s, and a phrase
// longer than `maxWords` words or `maxDur` s is cut into even parts. A cue stays `hold` s after its last word (at
// least `min` s on screen) unless the next one comes first.
export function cues(words, { maxWords = 5, maxDur = 3, gap = 0.7, hold = 0.5, min = 0.8 } = {}) {
  const phrases = [], out = [];
  words.forEach((w, i) => { if (!i || w.start - words[i - 1].end > gap || pauseOf(words[i - 1].word)) phrases.push([i, i + 1]); else phrases.at(-1)[1] = i + 1; });
  for (const [a, b] of phrases) {
    const parts = (k) => Array.from({ length: k }, (_, j) => [a + Math.round(((b - a) * j) / k), a + Math.round(((b - a) * (j + 1)) / k)]);
    let k = Math.ceil((b - a) / maxWords);
    while (k < b - a && parts(k).some(([x, y]) => words[y - 1].end - words[x].start > maxDur)) k++;
    for (const [x, y] of parts(k)) out.push({ start: words[x].start, end: words[y - 1].end, from: x, to: y });
  }
  return out.map((c, k) => ({ ...c, start: r3(c.start), end: r3(Math.max(c.end, Math.min(out[k + 1]?.start ?? Infinity, Math.max(c.end + hold, c.start + min)))), text: words.slice(c.from, c.to).map((w) => w.word).join(' ') }));
}

// Legibility of the cues, as fm check findings: on screen long enough, slow enough to read, one at a time.
export function captionFindings(data, { minDur = 0.8, maxCps = 20 } = {}) {
  const out = [], list = data?.cues || [], add = (code, message, t) => out.push({ level: 'warning', code, message, t: Math.round(t * 100) / 100 });
  list.forEach((c, i) => {
    const text = c.text ?? (data.words || []).slice(c.from, c.to).map((w) => w.word).join(' '), d = c.end - c.start, cps = text.length / Math.max(d, 1e-3), q = `"${text.slice(0, 32)}"`;
    if (d < minDur) add('caption-short', `caption ${q} is on screen ${d.toFixed(2)}s — under ${minDur}s it flashes by: merge it with a neighbour or give the voice more room`, c.start);
    else if (cps > maxCps) add('caption-fast', `caption ${q} needs ${cps.toFixed(0)} characters a second (comfortable ≤ 17, at most ${maxCps}) — fewer words per cue or more time`, c.start);
    if (i && c.start < list[i - 1].end - 0.01) add('caption-overlap', `caption ${q} starts at ${c.start.toFixed(2)}s, before the previous one ends (${list[i - 1].end.toFixed(2)}s)`, c.start);
  });
  return out;
}

// ---------- the page ----------
const CUES_TAG = /<script\b[^>]*\sid\s*=\s*["']fm-cues["'][^>]*>([\s\S]*?)<\/script>/i;
const BLOCK = /<!-- fm:captions\b[\s\S]*?<!-- \/fm:captions -->\n?/;

export function readCaptions(html) {
  const m = CUES_TAG.exec(html);
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
}

// One marked block before </body>: the data (also read by FM.cue and by fm sound's ducking) and the call that draws it.
export function applyCaptions(html, data) {
  const block = `<!-- fm:captions — written by fm captions (captions.json); run it again rather than editing here -->\n<script type="application/json" id="fm-cues">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>\n<script>FM.captions();</script>\n<!-- /fm:captions -->\n`;
  const marked = html.replace(BLOCK, '\u0000').replace(new RegExp(CUES_TAG.source + '[ \\t]*\\n?', 'gi'), '');
  if (marked.includes('\u0000')) return marked.replace('\u0000', () => block);
  const at = marked.lastIndexOf('</body>');
  return at < 0 ? marked + '\n' + block : marked.slice(0, at) + block + marked.slice(at);
}

export async function captionsCommand(project, flags = {}, log = () => {}) {
  const style = typeof flags.style === 'string' ? flags.style : null;
  if (flags.style != null && !STYLES.includes(style)) throw new FmError(`--style is one of ${STYLES.join(', ')}`);
  const { html, token } = readSource(project), old = readCaptions(html);
  const vfile = join(project.root, 'voice.json'), vj = existsSync(vfile) ? readJson(vfile) : null;
  const text = typeof flags.text === 'string' ? flags.text : vj?.text, from = num(flags.from);
  let words, how;
  if (typeof flags.words === 'string') {
    words = readWords(readJson(resolve(flags.words))).map((w) => ({ ...w, start: r3(w.start + (from || 0)), end: r3(w.end + (from || 0)) }));
    how = `timings from ${flags.words}`;
  } else if (vj?.words?.length && typeof flags.wav !== 'string' && (typeof flags.text !== 'string' || flags.text.trim() === String(vj.text).trim())) {
    const at = from ?? (vj.at || 0); // the engine said where each word is: exact, no need to guess from the sound
    words = vj.words.map((w) => ({ word: w.word, start: r3(w.start + at), end: r3(w.end + at) }));
    how = `timed by ${vj.engine || 'the engine'} (voice.json)${at ? ` (placed at ${at}s)` : ''}`;
  } else if (text && num(flags.dur) > 0) {
    words = spread(split(text), from || 0, (from || 0) + num(flags.dur)).map((w) => ({ word: w.word, start: r3(w.start), end: r3(w.end) }));
    how = `spread by weight over ${num(flags.dur)}s — no audio, so the timings are estimates`;
  } else if (text && (typeof flags.wav === 'string' || vj?.file)) {
    const file = typeof flags.wav === 'string' ? resolve(flags.wav) : resolve(project.root, vj.file), at = from ?? (typeof flags.wav === 'string' ? 0 : vj?.at || 0);
    const spans = speech(pcm(file, { rate: 16000 }), 16000);
    words = align(text, spans).map((w) => ({ ...w, start: r3(w.start + at), end: r3(w.end + at) }));
    how = `aligned on ${spans.length} speech span${spans.length === 1 ? '' : 's'} of ${relative(project.root, file) || file}${at ? ` (placed at ${at}s)` : ''}`;
  } else if (old?.words?.length) {
    words = old.words;
    how = 'the words already in index.html';
  } else throw new FmError('usage: fm captions [dir] --words words.json  |  --text "…" [--wav voice.wav]  |  --text "…" --dur s [--from s]   (after fm voice, plain fm captions)');
  const data = { style: style || old?.style || 'box', words, cues: cues(words) };
  writeFileSync(join(project.root, 'captions.json'), JSON.stringify(data, null, 1));
  const { refreshRuntime } = await import('./sound.js'); // an older vendor/fm.js has no FM.captions
  refreshRuntime(project, log);
  const out = applyCaptions(html, data);
  if (out !== html) writeSource(project, out, token, 'fm captions');
  if (flags.json) return data;
  const found = captionFindings(data);
  return [
    `captions ${words.length} words in ${data.cues.length} cues · style ${data.style} · ${words[0].start.toFixed(2)}s → ${words.at(-1).end.toFixed(2)}s · ${how}`,
    `         ${join(project.root, 'captions.json')} and the fm:captions block of index.html (FM.captions draws them; fm undo reverts)`,
    ...found.map((f) => `warning  ${f.code.padEnd(16)} ${f.t.toFixed(2)}s  ${f.message}`),
  ].join('\n');
}
