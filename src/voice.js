// fm voice: narration from text-to-speech (an installed piper, the OpenAI or ElevenLabs API, or any command), made 48 kHz
// mono at a speech loudness and declared as <audio id="fm-voice">; fm sound ducks the music under it. Keys come from the
// environment only and are never printed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { level, loudness } from './audio.js';
import { FmError, lastLine, readSource, run, writeSource } from './project.js';

export const ENGINES = ['piper', 'openai', 'elevenlabs', 'cmd'];
const LUFS = -14; // the master's level: the render upmixes a mono track at -3 dB a side, so it plays as loud as it measures

// "tts --in {textfile} -o {out}" → argv, quotes respected, no shell: {text}, {textfile} and {out} are put inside each word.
export function argv(template, vars) {
  const out = [];
  let cur = null, q = null;
  for (const ch of template) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") { q = ch; cur ??= ''; }
    else if (/\s/.test(ch)) { if (cur != null) out.push(cur); cur = null; }
    else cur = (cur ?? '') + ch;
  }
  if (q) throw new FmError('--cmd has an unclosed quote');
  if (cur != null) out.push(cur);
  return out.map((a) => a.replace(/\{(text|textfile|out)\}/g, (_, k) => vars[k]));
}

function exec(bin, args, input, missing) {
  const r = spawnSync(bin, args, { input, encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error?.code === 'ENOENT') throw new FmError(missing);
  if (r.status !== 0) throw new FmError(`${bin} failed: ${lastLine(r.stderr) || r.error?.message || `exit ${r.status}`}`);
}

async function post(url, headers, body, file) {
  const host = new URL(url).host;
  let res;
  try { res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(180_000) }); }
  catch (e) { throw new FmError(`could not reach ${host}: ${e.cause?.message || e.message}`); }
  if (!res.ok) throw new FmError(`${host} answered ${res.status}: ${(await res.text()).replace(/\s+/g, ' ').slice(0, 300)}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

const key = (engine, name) => {
  if (!process.env[name]) throw new FmError(`${engine} needs $${name} in the environment (fm reads keys from nowhere else)`);
  return process.env[name];
};

// Character times (ElevenLabs alignment) → [{ word, start, end }]: a word runs from its first letter's start to its last's end.
export function charWords(a) {
  const ch = a?.characters, s = a?.character_start_times_seconds, e = a?.character_end_times_seconds, out = [];
  if (!Array.isArray(ch) || !Array.isArray(s) || !Array.isArray(e) || ch.length !== s.length || ch.length !== e.length) return null;
  let cur = null;
  ch.forEach((c, i) => {
    if (/\s/.test(c)) { cur = null; return; }
    if (!cur) out.push((cur = { word: c, start: s[i], end: e[i] }));
    else { cur.word += c; cur.end = e[i]; }
  });
  const r3 = (x) => Math.round(x * 1000) / 1000;
  return out.length ? out.map((w) => ({ word: w.word, start: r3(w.start), end: r3(Math.max(w.start, w.end)) })) : null;
}

// The engine's own audio into `raw`; returns the voice's name for voice.json (or { voice, words } when the engine timed the words).
async function synth(engine, text, raw, o) {
  const opt = (k) => (typeof o[k] === 'string' ? o[k] : null);
  if (engine === 'piper') {
    const model = opt('model') || process.env.PIPER_MODEL;
    if (!model) throw new FmError('piper needs a voice model: set PIPER_MODEL=/path/to/voice.onnx (or --model) — voices: https://huggingface.co/rhasspy/piper-voices');
    exec('piper', ['--model', model, '--output_file', raw], text, 'piper not found — install it (pip install piper-tts) or pick another --engine (openai, elevenlabs, cmd)');
    return basename(model).replace(/\.onnx$/, '');
  }
  if (engine === 'openai') {
    const voice = opt('voice') || 'alloy';
    await post('https://api.openai.com/v1/audio/speech', { Authorization: `Bearer ${key(engine, 'OPENAI_API_KEY')}` }, { model: opt('model') || 'gpt-4o-mini-tts', voice, input: text, response_format: 'wav' }, raw);
    return voice;
  }
  if (engine === 'elevenlabs') {
    const k = key(engine, 'ELEVENLABS_API_KEY'), voice = opt('voice') || process.env.ELEVENLABS_VOICE_ID;
    if (!voice) throw new FmError('elevenlabs needs --voice <voice id> (or $ELEVENLABS_VOICE_ID)');
    // with-timestamps: the same audio plus each character's time, so captions get the words where they are said
    const json = `${raw}.json`;
    await post(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=mp3_44100_128`, { 'xi-api-key': k }, { text, model_id: opt('model') || 'eleven_multilingual_v2' }, json);
    let j;
    try { j = JSON.parse(readFileSync(json, 'utf8')); } catch { throw new FmError('api.elevenlabs.io answered something that is not JSON'); }
    if (!j.audio_base64) throw new FmError('api.elevenlabs.io sent no audio');
    writeFileSync(raw, Buffer.from(j.audio_base64, 'base64'));
    return { voice, words: charWords(j.alignment) };
  }
  const cmd = opt('cmd');
  if (!cmd || !cmd.includes('{out}')) throw new FmError('--engine cmd needs --cmd "<program and arguments, with {out} and {text} or {textfile}>" (text on stdin when neither)');
  const textfile = join(dirname(raw), 'text.txt');
  writeFileSync(textfile, text);
  const [bin, ...args] = argv(cmd, { text, textfile, out: raw });
  exec(bin, args, /\{text(file)?\}/.test(cmd) ? '' : text, `${bin} not found (--cmd)`);
  return opt('voice');
}

// <audio id="fm-voice"> right after the root's opening tag, or the one already there updated.
const VOICE = /<audio\b[^>]*\sid\s*=\s*["']fm-voice["'][^>]*>(?:\s*<\/audio>)?/i;
const ROOT = /<[a-z][\w-]*\b[^>]*\sdata-composition-id\s*=\s*["'][^"']+["'][^>]*>/i;
export function applyVoice(html, { src, start, duration }) {
  const clean = html.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)), old = VOICE.exec(clean);
  const tag = `<audio id="fm-voice" src="${src.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}" data-start="${start}" data-duration="${duration}" data-volume="1"></audio>`;
  if (old) return html.slice(0, old.index) + tag + html.slice(old.index + old[0].length);
  const root = ROOT.exec(clean);
  if (!root) throw new FmError('index.html has no root element with data-composition-id');
  const at = root.index + root[0].length;
  return html.slice(0, at) + `\n  ${tag}` + html.slice(at);
}

export async function voiceCommand(text, dir = '.', flags = {}) {
  if (!text) throw new FmError(`usage: fm voice "<text>" [dir] [--engine ${ENGINES.join('|')}] [--voice v] [--model m] [--cmd "…{text}…{out}"] [--out assets/voice.wav] [--at s]`);
  const engine = typeof flags.engine === 'string' ? flags.engine : typeof flags.cmd === 'string' ? 'cmd' : 'piper';
  if (!ENGINES.includes(engine)) throw new FmError(`--engine is one of ${ENGINES.join(', ')}`);
  const root = resolve(dir), out = resolve(root, typeof flags.out === 'string' ? flags.out : 'assets/voice.wav');
  const isFilm = existsSync(join(root, 'index.html')), at = Number(flags.at) > 0 ? Number(flags.at) : 0;
  mkdirSync(join(root, '.fm'), { recursive: true });
  const work = mkdtempSync(join(root, '.fm', 'voice-'));
  let voice, words = null;
  try {
    const raw = join(work, 'raw');
    voice = await synth(engine, text, raw, flags);
    if (voice && typeof voice === 'object') ({ voice, words } = voice);
    if (!existsSync(raw) || !statSync(raw).size) throw new FmError(`${engine} wrote no audio`);
    mkdirSync(dirname(out), { recursive: true });
    // Measured, then levelled (gain, a gentle compressor, a limiter) and measured again: ffmpeg's one-pass loudnorm
    // falls short on a clip this short with speech's peaks (an espeak line came out at -17 LUFS for a -14 target).
    const clean = join(work, 'clean.wav');
    run('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-vn', '-af', 'highpass=f=70', '-ac', '1', '-ar', '48000', '-c:a', 'pcm_f32le', clean], `ffmpeg could not read what ${engine} produced`);
    await level(clean, out, { lufs: LUFS, peak: -1.5, pre: ['acompressor=threshold=0.1:ratio=2.5:attack=8:release=150:knee=4'], codec: ['-ac', '1', '-ar', '48000', '-c:a', 'pcm_s16le'] });
  } finally { rmSync(work, { recursive: true, force: true }); }
  const duration = Math.round(Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).stdout) * 1000) / 1000;
  const lufs = loudness(out)?.lufs ?? null, file = relative(root, out);
  const inside = !file.startsWith('..') && !/^[a-z]:|^\//i.test(file);
  writeFileSync(join(root, 'voice.json'), JSON.stringify({ text, engine, voice: voice || null, file: inside ? file : out, at, duration, lufs, ...(words ? { words } : {}) }, null, 1));
  const lines = [`voice    ${out}  ${duration.toFixed(2)}s · ${lufs != null ? `${lufs.toFixed(1)} LUFS` : 'silent'} mono 48 kHz · ${engine}${voice ? ` (${voice})` : ''}${words ? ` · ${words.length} words timed by the engine` : ''}`];
  if (isFilm && inside) {
    const project = { root, index: join(root, 'index.html'), om: join(root, '.fm') }, { html, token } = readSource(project);
    const next = applyVoice(html, { src: file.split('\\').join('/'), start: at, duration });
    if (next !== html) writeSource(project, next, token, 'fm voice');
    lines.push(`         <audio id="fm-voice"> at ${at}s in index.html · voice.json — next: fm captions (word timings), then fm sound (the music ducks under the speech)`);
  } else lines.push(`         voice.json in ${root}${isFilm ? ' — the file is outside the project, so the film does not play it' : ''}`);
  return lines.join('\n');
}
