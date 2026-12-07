// The framemaxxing renderer: Chrome loads the film, we seek to each frame time, take a picture and
// stream it into ffmpeg; the soundtrack is put under the picture as it is. Any page error, missing
// frame or timeout stops the render with a non-zero exit — a film is never delivered from a run that
// did not go clean.
//
// Speed comes from doing everything at once: all browsers start together, the sound is encoded while
// the picture renders, and the work is dealt to the browsers in small runs of frames.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLoudness, encodeAudio, hasAudio } from './audio.js';
import { openFilm } from './capture.js';
import { cleanupOnInterrupt } from './cdp.js';
import { extractClip } from './frames.js';
import { FmError, readSource, readVariables } from './project.js';

const PRE_ROLL = 2;
const SHUTTER = 0.5; // 180 degrees: the shutter is open for half of each frame interval

// Where a media element's file is on disk (the page reports the URL it resolved, or the attribute as written).
function localPath(src, root) {
  if (!src) return null;
  if (src.startsWith('file:')) return fileURLToPath(src);
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return null; // http(s), data, blob
  return isAbsolute(src) ? src : resolve(root, src.split(/[?#]/)[0]);
}

// Browsers working on one film. Measured on a 14-core Mac: throughput rises to 8 browsers and then stays flat.
export const defaultWorkers = () => Math.max(1, Math.min(8, Math.round(cpus().length * 0.6)));

// Per container: how the picture is encoded (opaque or with alpha) and how the sound goes with it.
const BT709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
const yuv = (pix) => `scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=${pix}`;
const CONTAINERS = {
  mp4: {
    picture: ({ preset, crf, fps }) => ({ vf: yuv('yuv420p'), args: ['-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-g', String(fps * 2), ...BT709, '-movflags', '+faststart'] }),
    sound: { file: 'sound.m4a', codec: ['-c:a', 'aac', '-b:a', '256k', '-ar', '48000'] },
  },
  mov: {
    // ProRes: 422 HQ for an opaque film, 4444 with a 16-bit alpha for an overlay
    picture: ({ alpha }) => (alpha
      ? { vf: yuv('yuva444p10le'), args: ['-c:v', 'prores_ks', '-profile:v', '4', '-alpha_bits', '16', '-vendor', 'apl0', ...BT709] }
      : { vf: yuv('yuv422p10le'), args: ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0', ...BT709] }),
    sound: { file: 'sound.mov', codec: ['-c:a', 'pcm_s16le', '-ar', '48000'] },
  },
  webm: {
    picture: ({ alpha, fps }) => ({ vf: yuv(alpha ? 'yuva420p' : 'yuv420p'), args: ['-c:v', 'libvpx-vp9', '-crf', '20', '-b:v', '0', '-row-mt', '1', '-deadline', 'good', '-cpu-used', '2', '-g', String(fps * 2), ...(alpha ? ['-auto-alt-ref', '0'] : []), ...BT709] }),
    sound: { file: 'sound.webm', codec: ['-c:a', 'libopus', '-b:a', '192k', '-ar', '48000'] },
  },
  // GIF: a near-lossless picture first, then a palette made for this film and applied in a second pass
  gif: {
    picture: ({ fps }) => ({ vf: yuv('yuv444p'), args: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '8', '-g', String(fps * 2), ...BT709] }),
    sound: null,
  },
};
export const FORMATS = Object.keys(CONTAINERS);

async function renderFrames(project, { fps, out, format = 'mp4', transparent = false, blur = 1, video = 'extract', frameFormat = 'png', workers = defaultWorkers(), shotFormat = null, paintWaits = 0, chunk = 8, preset = 'veryfast', crf = 16, software = false, onFrame = null, variables = null, allowPageErrors = false, prepare = null, verify = null, onLog = () => {}, onNote = onLog, onWarn = () => {} }) {
  if (!['extract', 'seek'].includes(video)) throw new FmError('--video must be extract or seek');
  if (!['jpg', 'png'].includes(frameFormat)) throw new FmError('--frames must be jpg or png');
  const box = CONTAINERS[format];
  if (!box) throw new FmError(`format must be one of ${FORMATS.join(', ')}`);
  // an overlay needs the alpha channel all the way: PNG pictures out of Chrome
  const shot = transparent ? 'png' : shotFormat || 'jpeg';
  const t0 = Date.now();
  const at = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`;
  const open = (log) => openFilm(project.index, { video, variables, paintWaits, shotFormat: shot, transparent, chromeArgs: software ? ['--disable-gpu-compositing', '--use-angle=swiftshader'] : [], ...(log ? { onLog } : {}) });
  // every browser starts at once; extra ones (a film too short to share) are closed again below
  const want = Math.max(1, Math.round(workers) || 1);
  const opened = await Promise.allSettled(Array.from({ length: want }, (_, i) => open(i === 0)));
  let films = opened.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const failedOpen = opened.find((r) => r.status === 'rejected');
  if (failedOpen) { await Promise.all(films.map((f) => f.close({ fast: true }))); throw failedOpen.reason; }
  // prepare(page): work that needs the loaded film before the first frame (fm render refreshes the soundtrack from
  // it). It returns true when it rewrote index.html; the browsers then load the new version.
  if (prepare) {
    let rewrote;
    try { rewrote = await prepare(films[0]); } catch (e) { await Promise.all(films.map((f) => f.close({ fast: true }))); throw e; }
    if (rewrote) {
      await Promise.all(films.map((f) => f.close({ fast: true })));
      const again = await Promise.allSettled(films.map((_, i) => open(i === 0)));
      films = again.filter((r) => r.status === 'fulfilled').map((r) => r.value);
      const failed = again.find((r) => r.status === 'rejected');
      if (failed) { await Promise.all(films.map((f) => f.close({ fast: true }))); throw failed.reason; }
    }
  }
  const film = films[0];
  const sig = await film.evaluate('window.__fmEngine.signature()').catch(() => null);
  if (sig?.on) onNote(`signature on: "Made with framemaxxing" in a free corner for the last 1.2s (data-fm-signature="off" removes it)`);
  const tmp = mkdtempSync(join(tmpdir(), 'fm-render-'));
  const forgetTmp = cleanupOnInterrupt(() => rmSync(tmp, { recursive: true, force: true }));
  const picture = join(tmp, format === 'gif' ? 'picture.mp4' : `picture.${format}`);
  const stats = {};
  let enc = null;
  const stopSound = new AbortController(); // a render that fails must not leave the sound encoder running
  try {
    const duration = film.info.duration;
    const frames = Math.round(duration * fps);
    stats.scenes = Object.fromEntries(Object.entries(film.info.labels || {}).filter(([k]) => k.startsWith('scene:')));
    if (!(frames > 0)) throw new FmError('the composition has zero length');
    if (film.info.width % 2 || film.info.height % 2) throw new FmError(`${film.info.width}x${film.info.height}: video needs an even width and height`);
    const count = Math.max(1, Math.min(films.length, Math.ceil(frames / 30)));
    if (count < films.length) { await Promise.all(films.slice(count).map((f) => f.close())); films = films.slice(0, count); }
    onLog(`film     ${film.info.width}x${film.info.height}, ${duration}s at ${fps} fps = ${frames} frames, ${format}${transparent ? ' with alpha' : ''}, video ${video}`);
    onLog(`workers  ${count}  ${at()}`);

    // Footage and sound tracks the page declares.
    // a window without data-duration is open-ended; Infinity comes back from the page as null
    const items = (await film.media()).map((m) => ({ ...m, duration: m.duration == null ? Infinity : m.duration }));
    const tracks = [];
    const clips = items.filter((m) => m.tag === 'video' && m.src);
    if (video === 'extract' && clips.length) {
      const cache = join(project.om, 'cache', 'frames');
      mkdirSync(cache, { recursive: true });
      const queue = clips.slice();
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let m; (m = queue.shift());) {
          const file = localPath(m.src, project.root);
          if (!file || !existsSync(file)) throw new FmError(`video #${m.id}: ${m.src} is not a file in the project`);
          const span = Math.min(m.duration, Math.max(0, duration - m.start)) * m.rate;
          const table = await extractClip(file, { from: m.mediaStart, to: m.mediaStart + span, cacheDir: cache, format: frameFormat, onLog });
          await Promise.all(films.map((f) => f.setFrames(m.id, table)));
        }
      }));
      stats.clips = clips.length;
      onLog(`footage  ${clips.length} clip(s) ready  ${at()}`);
    }
    for (const m of items) {
      const file = localPath(m.src, project.root);
      if (m.tag === 'audio' && file) tracks.push({ file, start: m.start, duration: m.duration, mediaStart: m.mediaStart, rate: m.rate, volume: m.volume });
      else if (m.tag === 'video' && !m.muted && file && hasAudio(file)) tracks.push({ file, start: m.start, duration: m.duration, mediaStart: m.mediaStart, rate: m.rate, volume: m.volume });
    }
    for (const t of tracks) if (!existsSync(t.file)) throw new FmError(`audio ${t.file} does not exist`);
    // An overlay goes on top of an edit that already has the sound; a GIF has none.
    const withSound = box.sound && !transparent ? tracks : [];
    const soundFile = box.sound && join(tmp, box.sound.file);
    const sound = withSound.length ? encodeAudio(withSound, soundFile, { duration, codec: box.sound.codec, signal: stopSound.signal }).then(async (r) => {
      // a single wrapped file must come out as loud as it went in (checked on the encoded track, while the picture renders)
      r.loudness = checkLoudness(soundFile, withSound.length === 1 ? withSound.map((t) => t.file) : []);
      return r;
    }) : Promise.resolve({ mode: 'none', tracks: 0 });
    sound.catch(() => {}); // awaited below; a failure there must not surface early as an unhandled rejection

    // Picture: frames into the encoder. With blur, N sub-frames per output frame are averaged by ffmpeg.
    const N = Math.max(1, Math.round(blur) || 1);
    const enc0 = box.picture({ preset, crf, fps, alpha: transparent });
    const vf = [];
    if (N > 1) vf.push(`tmix=frames=${N}`, `select=eq(mod(n\\,${N})\\,${N - 1})`, `setpts=PTS-${N - 1}`);
    vf.push(enc0.vf);
    const args = ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps * N), '-c:v', shot === 'png' ? 'png' : 'mjpeg', '-i', '-', '-vf', vf.join(','),
      ...enc0.args, '-r', String(fps), picture];
    enc = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let encErr = '';
    enc.stderr.on('data', (b) => { encErr += b; });
    const encoded = new Promise((ok, fail) => {
      enc.on('error', (e) => fail(new FmError(`could not start ffmpeg: ${e.message}`)));
      enc.on('close', (code) => (code === 0 ? ok() : fail(new FmError(`ffmpeg stopped (${code}): ${encErr.trim().split('\n').pop()}`))));
    });
    encoded.catch(() => {}); // a render that stops early kills ffmpeg; that must not surface as an unhandled rejection
    enc.stdin.on('error', () => {}); // the close handler above reports why

    const write = async (buf) => {
      if (enc.exitCode != null) throw new FmError(`ffmpeg stopped early: ${encErr.trim().split('\n').pop()}`);
      // an encoder that dies while the pipe is full never drains: wake on its exit too, then report it
      // both listeners go once either fires: a long render waits here every frame and must not pile them up
      if (!enc.stdin.write(buf)) await new Promise((ok) => { const done = () => { enc.stdin.off('drain', done); enc.off('close', done); ok(); }; enc.stdin.once('drain', done); enc.once('close', done); });
      if (enc.exitCode != null) throw new FmError(`ffmpeg stopped early: ${encErr.trim().split('\n').pop()}`);
    };
    // Work goes out in small runs of consecutive frames (chunk), dealt round-robin: a heavy scene is spread over all
    // browsers, and because each browser always gets the same runs, a render repeats exactly (a first-come queue would
    // give a browser different frames each time, and Chrome's painting remembers what it painted before).
    // The encoder gets the frames in order.
    // A browser that skipped frames first replays the timelines through them (no painting): what a timeline remembers is
    // then what a render from frame 0 would have.
    const timesFor = (i) => Array.from({ length: N }, (_, k) => (N === 1 ? i / fps : Math.min(duration, Math.max(0, i / fps + (k / N - 0.5) * SHUTTER / fps))));
    const ready = new Map(); // frame -> its image(s), waiting for its turn
    let writeAt = 0, pumping = false, failed = null, wake = () => {};
    const ahead = count * chunk * 2; // how far past the encoder a browser may run
    const pump = async () => {
      if (pumping) return;
      pumping = true;
      try {
        while (ready.has(writeAt)) { const bufs = ready.get(writeAt); ready.delete(writeAt); writeAt++; wake(); for (const b of bufs) await write(b); }
      } finally { pumping = false; }
    };
    let lastLog = Date.now();
    const tr = Date.now();
    await Promise.all(films.map(async (f, wi) => {
      let pos = -1, c = wi; // last frame this browser has been through
      try {
        for (;;) {
          const start = c * chunk;
          if (failed || start >= frames) return;
          while (!failed && start - writeAt >= ahead) await new Promise((ok) => { wake = ok; setTimeout(ok, 100); });
          c += count;
          if (start > pos + 1) {
            // catch up: the timelines through the skipped frames without painting, then PRE_ROLL painted frames so the
            // compositor is in the state a continuous render would have (without them the chunk's first frames differ slightly)
            const painted = Math.min(PRE_ROLL, start - pos - 1), quiet = start - pos - 1 - painted;
            if (quiet > 0) await f.advance(Array.from({ length: quiet }, (_, j) => timesFor(pos + 1 + j)).flat());
            for (let j = start - painted; j < start; j++) for (const t of timesFor(j)) await f.seek(t);
          }
          for (let i = start; i < Math.min(frames, start + chunk); i++) {
            const bufs = [];
            for (const t of timesFor(i)) {
              await f.seek(t);
              if (f.errors.length && !allowPageErrors) throw new FmError(`the page reported an error at ${t.toFixed(2)}s:\n  ${[...new Set(f.errors)].slice(0, 6).join('\n  ')}`);
              bufs.push(await f.shot());
            }
            if (onFrame) onFrame(i, bufs);
            ready.set(i, bufs);
            pos = i;
            await pump();
          }
          if (Date.now() - lastLog > 2000) { onLog(`frame    ${writeAt}/${frames}  ${(writeAt / ((Date.now() - tr) / 1000)).toFixed(1)} fps`); lastLog = Date.now(); }
        }
      } catch (e) { failed = failed || e; wake(); throw e; }
    }));
    await pump();
    enc.stdin.end();
    await encoded;
    stats.renderSeconds = (Date.now() - tr) / 1000;
    onLog(`encoded  ${at()}`);

    const es = await film.stats();
    Object.assign(stats, { engine: es, workers: count });
    const stalls = films.reduce((n, f) => n + f.stalls, 0);
    if (stalls) onWarn(`${stalls} screenshot(s) had to be asked for again (the machine is very busy); the frames are complete`);
    const errors = films.flatMap((f) => f.errors);
    for (const w of new Set((await Promise.all(films.map((f) => f.stats()))).flatMap((x) => x.warnings))) onWarn(`video ${w}: the clip is shorter than its data-duration — it holds the last frame`);
    if (errors.length && !allowPageErrors) throw new FmError(`the page reported errors:\n  ${[...new Set(errors)].slice(0, 6).join('\n  ')}`);
    if (errors.length) onWarn(`${new Set(errors).size} page error(s) ignored (--allow-page-errors): ${[...new Set(errors)][0]}`);

    // Count the frames before anything else touches the picture: exactly one per frame time, or the render failed.
    const probe = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', picture], { encoding: 'utf8' });
    const got = Number(/\d+/.exec(probe.stdout)?.[0]);
    if (got !== frames) throw new FmError(`expected ${frames} frames, the picture has ${probe.stdout.trim() || 'none'}${probe.stderr ? ` (${probe.stderr.trim().split('\n').pop()})` : ''}`);

    const final = join(tmp, `film.${format}`);
    const mux = await sound;
    if (format === 'gif') makeGif(picture, final, fps);
    else if (mux.mode === 'none') copyFileSync(picture, final);
    else {
      // both streams are already encoded: the mux only copies them
      const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', picture, '-i', soundFile, '-map', '0:v', '-map', '1:a', '-c', 'copy', ...(format === 'webm' ? [] : ['-movflags', '+faststart']), final], { encoding: 'utf8' });
      if (r.status !== 0) throw new FmError(`could not put the sound under the picture: ${(r.stderr || '').trim().split('\n').pop()}`);
    }
    if (mux.loudness) stats.loudness = mux.loudness;
    stats.audio = mux.mode;
    onLog(`muxed    ${at()}`);
    if (verify) verify(final); // a file that fails its check never reaches out/
    mkdirSync(join(out, '..'), { recursive: true });
    copyFileSync(final, out); // a .part path: render() renames it once complete
    stats.totalSeconds = (Date.now() - t0) / 1000;
    stats.frames = frames;
    return { out, stats, frames };
  } catch (e) {
    try { enc?.kill('SIGKILL'); } catch { /* gone */ }
    stopSound.abort();
    throw e;
  } finally {
    if (process.env.FM_CPU) { // measuring: CPU seconds of every browser process group and the encoder
      const rows = spawnSync('ps', ['-Ao', 'pgid=,time=,comm='], { encoding: 'utf8' }).stdout.split('\n').map((l) => l.trim().split(/\s+/));
      const sec = (t) => t.split(':').reduce((a, x) => a * 60 + Number(x), 0);
      const groups = new Set(films.map((f) => String(f.pid)));
      onLog(`cpu      browsers ${rows.filter((r) => groups.has(r[0])).reduce((a, r) => a + sec(r[1]), 0).toFixed(1)}s`);
    }
    await Promise.all(films.map((f) => f.close({ fast: true })));
    // Windows: a browser can hold files in tmp for a moment after close(); retry, and never let cleanup hide the real result
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (err) { onWarn(`could not remove ${tmp}: ${err.code || err.message}`); }
    forgetTmp();
  }
}

// Two passes: a palette made from this film's own colours, then the picture mapped onto it.
function makeGif(picture, out, fps) {
  const palette = join(picture, '..', 'palette.png');
  const a = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', picture, '-vf', 'palettegen=max_colors=256:stats_mode=diff', palette], { encoding: 'utf8' });
  if (a.status !== 0) throw new FmError(`could not make the GIF palette: ${(a.stderr || '').trim().split('\n').pop()}`);
  const b = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', picture, '-i', palette, '-lavfi', `fps=${Math.min(fps, 50)}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, '-loop', '0', out], { encoding: 'utf8' });
  if (b.status !== 0) throw new FmError(`could not write the GIF: ${(b.stderr || '').trim().split('\n').pop()}`);
}

const ALPHA = ['mov', 'webm'];

// The next free version. Nothing is written under the final name until the film is complete: the render goes to
// <name>.part (claimed exclusively, so two renders started together never pick the same version) and is renamed at
// the end. A render that dies leaves no zero-byte film behind (upstream huashu-motion issue #3).
export function nextOutput(project, ext) {
  const dir = join(project.root, 'out');
  mkdirSync(dir, { recursive: true });
  const base = project.root.split(sep).pop();
  const top = Math.max(0, ...readdirSync(dir).map((f) => (f.startsWith(`${base}-v`) ? parseInt(f.slice(base.length + 2), 10) || 0 : 0)));
  for (let v = top + 1; ; v++) {
    const file = join(dir, `${base}-v${v}.${ext}`);
    if (existsSync(file)) continue;
    try { writeFileSync(file + '.part', '', { flag: 'wx' }); return file; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

// --transparent: an overlay layer for an editor (CapCut / Premiere / Final Cut). MOV is ProRes 4444
// with alpha (WebM VP9 alpha also works); a composition that declares a boolean variable
// `transparent` gets it set to true for this render (hide the footage, clear the background); the
// sound is dropped because the edit underneath already has it; and the result is checked for alpha.
export async function render(project, { format, fps, out, transparent = false, blur = 1, video = 'extract', workers, frameFormat, tune = {}, allowPageErrors = false, prepare = null, onLog = () => {}, onNote = onLog, onWarn = () => {} } = {}) {
  const { html } = readSource(project);
  // --out film.gif with no --format: the extension says it
  format = format || FORMATS.find((f) => out?.toLowerCase().endsWith('.' + f)) || (transparent ? 'mov' : 'mp4');
  // Default to the frame rate the composition asks for (data-fps on the root), else 30.
  const rootTag = /<[a-z][\w-]*\b[^>]*\sdata-composition-id\s*=[^>]*>/i.exec(html)?.[0] || '';
  fps = Number(fps || /\sdata-fps\s*=\s*["']?(\d+)/.exec(rootTag)?.[1] || 30);
  if (!FORMATS.includes(format)) throw new FmError(`format must be one of ${FORMATS.join(', ')}`);
  if (transparent && !ALPHA.includes(format)) throw new FmError(`--transparent needs a format with alpha: ${ALPHA.join(' or ')} (${format} has none)`);
  if (![24, 25, 30, 50, 60].includes(Number(fps))) throw new FmError('fps must be 24, 25, 30, 50 or 60');
  // --blur N: motion blur by rendering N subframes per output frame and averaging them, the way a
  // film camera's open shutter smears fast motion. Fast moves stop strobing; still frames are unchanged.
  // `--blur` alone: as many subframes as fit, up to 8 (4 leaves visible ghosts on very fast moves).
  blur = blur === true ? Math.min(8, Math.floor(240 / fps)) : Math.round(Number(blur) || 1);
  if (blur > 1 && (transparent || format === 'gif')) throw new FmError('--blur works with mp4, mov and webm (not with --transparent or gif)');
  if (blur > 1 && fps * blur > 240) throw new FmError(`--blur ${blur} at ${fps} fps needs ${fps * blur} sub-frames a second; the limit is 240 — lower --blur or --fps`);
  const switchVar = transparent && readVariables(html).some((v) => v.id === 'transparent' && v.type === 'boolean');
  const target = out || nextOutput(project, format), part = target + '.part';
  // If the process ends while the render is still running, the catch below never runs: drop the .part, never exit 0.
  const unfinished = () => {
    try { unlinkSync(part); } catch { /* already gone */ }
    if (!process.exitCode) process.exitCode = 1;
    try { writeSync(2, `fm: the render stopped before it finished, no file was written (${target})\n`); } catch { /* no stderr */ }
  };
  process.once('exit', unfinished);
  let r;
  try {
    r = await renderFrames(project, { fps, out: part, format, transparent, blur, video, variables: switchVar ? { transparent: true } : null, ...(workers ? { workers } : {}), ...(frameFormat ? { frameFormat } : {}), ...tune, allowPageErrors, prepare, verify: transparent ? (file) => checkOverlay(file, switchVar, onWarn) : null, onLog, onNote, onWarn });
    renameSync(part, target);
  } catch (e) {
    try { unlinkSync(part); } catch { /* gone */ }
    throw e;
  } finally {
    process.off('exit', unfinished);
  }
  const { token } = readSource(project); // what was rendered: the source after the sound refresh
  onLog(`done     ${r.frames} frames in ${r.stats.renderSeconds.toFixed(1)}s (${(r.frames / r.stats.renderSeconds).toFixed(1)} fps), total ${r.stats.totalSeconds.toFixed(1)}s, workers ${r.stats.workers}, sound ${r.stats.audio}${r.stats.loudness?.lufs != null ? `, ${r.stats.loudness.lufs} LUFS` : ''}`);
  mkdirSync(project.om, { recursive: true });
  writeFileSync(join(project.om, 'renders.jsonl'), JSON.stringify({ at: new Date().toISOString(), out: target, token, fps, format, video, workers: r.stats.workers, seconds: r.stats.totalSeconds, scenes: r.stats.scenes, ...(blur > 1 ? { blur } : {}), ...(transparent ? { transparent: true } : {}) }) + '\n', { flag: 'a' });
  return target;
}

// Make sure an overlay really is see-through: an alpha pixel format, and a middle frame that is not opaque
// everywhere (the usual mistake is a painted html/body/root background).
function checkOverlay(target, switchVar, onWarn) {
  const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 << 20 });
  const probe = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt:format=duration', '-of', 'json', target]);
  const info = JSON.parse(probe.stdout || '{}');
  const pix = info.streams?.[0]?.pix_fmt || '';
  // VP9 keeps alpha in a side stream that ffprobe reports as plain yuv420p; the encoder setting is the guarantee there
  if (!/\.webm$/i.test(target) && !/^(yuva|gbrap|rgba|bgra|argb|abgr|ya)/.test(pix)) throw new FmError(`${target} has no alpha channel (pixel format ${pix || 'unknown'})`);
  const mid = String((Number(info.format?.duration) || 0) / 2);
  const a = spawnSync('ffmpeg', ['-v', 'error', ...(/\.webm$/i.test(target) ? ['-c:v', 'libvpx-vp9'] : []), '-ss', mid, '-i', target, '-vf', 'alphaextract,scale=96:-1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 64 << 20 });
  const px = a.stdout || Buffer.alloc(0);
  if (a.status === 0 && px.length && px.every((v) => v === 255)) {
    onWarn(`the overlay is opaque at ${Number(mid).toFixed(1)}s — give html, body and the root element a transparent background${switchVar ? '' : ' (or declare a boolean variable "transparent" that does it; --transparent sets it to true)'}`);
  }
}
