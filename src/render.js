// The renderer: Chrome seeks each frame time, takes a picture and streams it into ffmpeg; the soundtrack goes under
// the picture as it is. Any page error or missing frame fails the render: no film from a run that was not clean.
// All browsers start together, the sound encodes while the picture renders, work is dealt in small runs of frames.
// The picture is made in ~10 s segments kept in .fm/render/<key>/ until delivery, so a killed render resumes; a browser
// that hangs or crashes is replaced and its frames retried.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLoudness, encodeAudio, hasAudio } from './audio.js';
import { ENGINE, openFilm } from './capture.js';
import { CdpError, cleanupOnInterrupt } from './cdp.js';
import { extractClip } from './frames.js';
import { FmError, lastLine, readJson, readSource, readVariables, rootNumber, run } from './project.js';

const PRE_ROLL = 2;
const SHUTTER = 0.5; // 180 degrees: the shutter is open for half of each frame interval
const SEGMENT = 10; // seconds of picture per resumable segment
const STALL_MS = 60_000, RETRIES = 2; // watchdog: a frame that takes longer restarts its browser, twice at most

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

// Footage: the part of each <video> the film shows, as images (extracted once, cached in .fm/cache/frames).
// Returns [[id, table]] to hand to every browser with setFrames.
export async function footage(project, items, { duration, frameFormat = 'png', onLog = () => {} }) {
  const cache = join(project.om, 'cache', 'frames');
  const queue = items.filter((m) => m.tag === 'video' && m.src), tables = [];
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let m; (m = queue.shift());) {
      const file = localPath(m.src, project.root);
      if (!file || !existsSync(file)) throw new FmError(`video #${m.id}: ${m.src} is not a file in the project`);
      const span = Math.min(m.duration, Math.max(0, duration - m.start)) * m.rate;
      tables.push([m.id, await extractClip(file, { from: m.mediaStart, to: m.mediaStart + span, cacheDir: cache, format: frameFormat, onLog })]);
    }
  }));
  return tables;
}
export const listMedia = async (film) => (await film.media()).map((m) => ({ ...m, duration: m.duration == null ? Infinity : m.duration })); // no data-duration = open-ended
// Times the timeline is cut at: scene starts and `cut:` labels.
export const cutsOf = (labels) => Object.entries(labels || {}).filter(([k, v]) => /^(scene|cut):/.test(k) && v > 0).map(([, v]) => v).sort((a, b) => a - b);

// The sub-frame times of frame i: n of them across a shutter centred on the frame, never opened across a cut (a frame
// on a cut does not blend in the scene before it, nor the last frame of a scene the next one).
export function shutterTimes(i, { fps, n = 1, duration, cuts = [] }) {
  const t = i / fps;
  if (n === 1) return [t];
  let lo = 0, hi = duration;
  for (const c of cuts) if (c <= t + 1e-6) lo = c; else { hi = Math.max(t, c - 1e-4); break; }
  return Array.from({ length: n }, (_, k) => Math.min(hi, Math.max(lo, t + (k / n - 0.5) * SHUTTER / fps)));
}

const sha256 = (file) => new Promise((ok, fail) => { const h = createHash('sha256'); createReadStream(file).on('error', fail).on('data', (b) => h.update(b)).on('end', () => ok(h.digest('hex'))); });
// What decides the picture: the settings, the source, the engine, and every file of the project by size and date.
function renderKey(project, settings) {
  const h = createHash('sha256').update(JSON.stringify(settings)).update(readFileSync(project.index)).update(readFileSync(ENGINE));
  for (const f of readdirSync(project.root, { recursive: true }).sort()) {
    if (/^(out|\.fm)([\\/]|$)/.test(f)) continue;
    const st = statSync(join(project.root, f), { throwIfNoEntry: false }); // a dangling link is no file
    if (st?.isFile()) h.update(`${f}\0${st.size}\0${st.mtimeMs}\0`);
  }
  return h.digest('hex').slice(0, 16);
}

class Stall extends Error {}
// A browser that hangs or went away (not a page that reports an error): worth a fresh browser and another try.
const lost = (e) => e instanceof Stall || (e instanceof CdpError && /timed out|browser is gone|Chrome exited|closed the (DevTools pipe|connection)/.test(e.message));

async function renderFrames(project, { fps, out, format = 'mp4', transparent = false, blur = 1, video = 'extract', frameFormat = 'png', workers = defaultWorkers(), shotFormat = null, paintWaits = 0, chunk = 8, segment = SEGMENT, stallTimeout = STALL_MS, retries = RETRIES, beginFrame = true, preset = 'veryfast', crf = 16, software = false, onFrame = null, variables = null, allowPageErrors = false, prepare = null, verify = null, onLog = () => {}, onNote = onLog, onWarn = () => {} }) {
  if (!['extract', 'seek'].includes(video)) throw new FmError('--video must be extract or seek');
  if (!['jpg', 'png'].includes(frameFormat)) throw new FmError('--frames must be jpg or png');
  const box = CONTAINERS[format];
  if (!box) throw new FmError(`format must be one of ${FORMATS.join(', ')}`);
  // an overlay needs the alpha channel all the way: PNG pictures out of Chrome
  const shot = transparent ? 'png' : shotFormat || 'jpeg';
  const t0 = Date.now();
  const at = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`;
  const open = (log) => openFilm(project.index, { video, variables, paintWaits, shotFormat: shot, transparent, beginFrame, chromeArgs: software ? ['--disable-gpu-compositing', '--use-angle=swiftshader'] : [], ...(log ? { onLog } : {}) });
  const closeAll = (list) => Promise.all(list.map((f) => f.close({ fast: true })));
  // every browser starts at once; extra ones (a film too short to share) are closed again below
  const openAll = async (n) => {
    const opened = await Promise.allSettled(Array.from({ length: n }, (_, i) => open(i === 0)));
    const ok = opened.filter((r) => r.status === 'fulfilled').map((r) => r.value), failed = opened.find((r) => r.status === 'rejected');
    if (failed) { await closeAll(ok); throw failed.reason; }
    return ok;
  };
  let films = await openAll(Math.max(1, Math.round(workers) || 1));
  // prepare(page): work that needs the loaded film before the first frame (fm render refreshes the soundtrack from
  // it). It returns true when it rewrote index.html; the browsers then load the new version.
  if (prepare) {
    let rewrote;
    try { rewrote = await prepare(films[0]); } catch (e) { await closeAll(films); throw e; }
    if (rewrote) { await closeAll(films); films = await openAll(films.length); }
  }
  const sig = await films[0].evaluate('window.__fmEngine.signature()').catch(() => null);
  if (sig?.on) onNote(`signature on: "Made with Frame Maxxing" in a free corner for the last 1.2s (data-fm-signature="off" removes it)`);
  const tmp = mkdtempSync(join(tmpdir(), 'fm-render-'));
  const forgetTmp = cleanupOnInterrupt(() => rmSync(tmp, { recursive: true, force: true }));
  const picture = join(tmp, format === 'gif' ? 'picture.mp4' : `picture.${format}`);
  const stats = {};
  const live = new Set(), finishing = []; // encoders running; segments completing
  const stopSound = new AbortController(); // a render that fails must not leave the sound encoder running
  try {
    const { info } = films[0];
    const { duration } = info;
    const frames = Math.round(duration * fps);
    stats.scenes = Object.fromEntries(Object.entries(info.labels || {}).filter(([k]) => k.startsWith('scene:')));
    if (!(frames > 0)) throw new FmError('the composition has zero length');
    if (info.width % 2 || info.height % 2) throw new FmError(`${info.width}x${info.height}: video needs an even width and height`);
    onLog(`film     ${info.width}x${info.height}, ${duration}s at ${fps} fps = ${frames} frames, ${format}${transparent ? ' with alpha' : ''}, video ${video}`);

    // footage and sound tracks the page declares
    const items = await listMedia(films[0]);
    const clips = video === 'extract' ? await footage(project, items, { duration, frameFormat, onLog }) : [];
    if (clips.length) {
      for (const f of films) for (const [id, table] of clips) await f.setFrames(id, table);
      stats.clips = clips.length;
      onLog(`footage  ${clips.length} clip(s) ready  ${at()}`);
    }
    const tracks = [];
    for (const m of items) {
      const file = localPath(m.src, project.root);
      if (file && (m.tag === 'audio' || (m.tag === 'video' && !m.muted && hasAudio(file)))) tracks.push({ id: m.id, file, start: m.start, duration: m.duration, mediaStart: m.mediaStart, rate: m.rate, volume: m.volume });
    }
    for (const t of tracks) if (!existsSync(t.file)) throw new FmError(`audio ${t.file} does not exist`);
    // An overlay goes on top of an edit that already has the sound; a GIF has none.
    const withSound = box.sound && !transparent ? tracks : [];
    const soundFile = box.sound && join(tmp, box.sound.file);
    // A narrated film (fm voice): the voice and the bed under it are levelled apart, so their sum is set to the delivery
    // level here (-14 LUFS, true peak under -1 dBTP). Every other film keeps its tracks as they are.
    const master = withSound.some((t) => t.id === 'fm-voice') ? { lufs: -14, peak: -1.2 } : null;
    stats.tracks = withSound.map((t) => ({ ...t, duration: Number.isFinite(t.duration) ? t.duration : null }));
    const sound = withSound.length ? encodeAudio(withSound, soundFile, { duration, codec: box.sound.codec, signal: stopSound.signal, master }).then(async (r) => {
      // a single wrapped file must come out as loud as it went in (checked on the encoded track, while the picture renders)
      r.loudness = checkLoudness(soundFile, withSound.length === 1 && !r.master ? withSound.map((t) => t.file) : []);
      return r;
    }) : Promise.resolve({ mode: 'none', tracks: 0 });
    sound.catch(() => {}); // awaited below; a failure there must not surface early as an unhandled rejection

    // Picture, in segments of ~10 s, each encoded on its own and recorded in a manifest with its SHA-256 once complete:
    // a render that was killed resumes with the segments that are missing or damaged; they are joined without re-encoding.
    // With blur, N sub-frames per output frame are averaged by ffmpeg.
    const N = Math.max(1, Math.round(blur) || 1);
    const cuts = cutsOf(info.labels);
    const enc0 = box.picture({ preset, crf, fps, alpha: transparent });
    const vf = [];
    if (N > 1) vf.push(`tmix=frames=${N}`, `select=eq(mod(n\\,${N})\\,${N - 1})`, `setpts=PTS-${N - 1}`);
    vf.push(enc0.vf);
    const encArgs = ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps * N), '-c:v', shot === 'png' ? 'png' : 'mjpeg', '-i', '-', '-vf', vf.join(','), ...enc0.args, '-r', String(fps)];
    const segLen = Math.max(1, Math.round(segment * fps / chunk)) * chunk; // whole runs of frames
    const ext = format === 'gif' ? 'mp4' : format;
    const settings = { v: 1, fps, format, transparent, N, video, frameFormat, shot, preset, crf, variables, frames, segLen, cuts, width: info.width, height: info.height };
    const key = renderKey(project, settings), store = join(project.om, 'render', key), manifestFile = join(store, 'manifest.json');
    mkdirSync(store, { recursive: true });
    for (const d of readdirSync(join(store, '..'))) { // segments of other sources, untouched for a day, will not be resumed
      const p = join(store, '..', d);
      if (d !== key && Date.now() - statSync(p).mtimeMs > 86_400_000) rmSync(p, { recursive: true, force: true });
    }
    let manifest = null;
    try { manifest = readJson(manifestFile); } catch { /* a first run */ }
    if (manifest?.key !== key) manifest = { key, settings, segments: {} };
    const segs = Array.from({ length: Math.ceil(frames / segLen) }, (_, s) => ({ file: `seg-${String(s).padStart(4, '0')}.${ext}`, from: s * segLen, to: Math.min(frames, (s + 1) * segLen) }));
    const kept = await Promise.all(segs.map(async (s) => { const m = manifest.segments[s.file]; return !!m && m.from === s.from && m.to === s.to && existsSync(join(store, s.file)) && (await sha256(join(store, s.file))) === m.sha256; }));
    const todo = segs.filter((s, i) => !kept[i]);
    if (todo.length < segs.length) onNote(`resume   ${segs.length - todo.length} of ${segs.length} segments already rendered (${store})`);
    let saving = Promise.resolve();
    const record = (s) => { saving = saving.then(async () => { manifest.segments[s.file] = { from: s.from, to: s.to, sha256: await sha256(join(store, s.file)) }; writeFileSync(manifestFile + '.tmp', JSON.stringify(manifest, null, 1)); renameSync(manifestFile + '.tmp', manifestFile); }); return saving; };

    // Runs of `chunk` frames of the segments to render, dealt round-robin: a heavy scene is spread over all browsers, and
    // each browser always gets the same runs, so a render repeats exactly (Chrome's painting remembers what it painted
    // before). The encoders get the frames in order. A browser that skipped frames first replays the timelines through
    // them without painting.
    const runs = todo.flatMap((s) => Array.from({ length: Math.ceil((s.to - s.from) / chunk) }, (_, k) => s.from + k * chunk));
    const needed = todo.reduce((n, s) => n + s.to - s.from, 0);
    const count = Math.max(1, Math.min(films.length, Math.ceil(needed / 30)));
    if (count < films.length) { await closeAll(films.slice(count)); films = films.slice(0, count); }
    onLog(`workers  ${count}  ${at()}`);
    const timesFor = (i) => shutterTimes(i, { fps, n: N, duration, cuts });
    const ready = new Map(); // frame -> its image(s), waiting for its turn
    let wrote = 0, pumping = false, failed = null, wake = () => {}, enc = null, restarts = 0;
    const ahead = count * chunk * 2; // how far past the encoder a browser may run
    const startSegment = (s) => {
      const p = spawn('ffmpeg', [...encArgs, join(store, s.file)], { stdio: ['pipe', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (b) => { err += b; });
      const done = new Promise((ok, fail) => {
        p.on('error', (e) => fail(new FmError(`could not start ffmpeg: ${e.message}`)));
        p.on('close', (code) => { live.delete(p); if (code === 0) ok(); else fail(new FmError(`ffmpeg stopped (${code}): ${lastLine(err)}`)); });
      });
      const finished = done.then(() => record(s));
      finished.catch(() => {}); // a render that stops early kills ffmpeg; that must not surface as an unhandled rejection
      p.stdin.on('error', () => {}); // the close handler above reports why
      live.add(p);
      return { p, s, err: () => err, finished };
    };
    const write = async (buf) => {
      const { p, err } = enc;
      const alive = () => { if (p.exitCode != null) throw new FmError(`ffmpeg stopped early: ${lastLine(err())}`); };
      alive();
      // an encoder that dies while the pipe is full never drains: wake on its exit too (both listeners go once either fires)
      if (!p.stdin.write(buf)) await new Promise((ok) => { const done = () => { p.stdin.off('drain', done); p.off('close', done); ok(); }; p.stdin.once('drain', done); p.once('close', done); });
      alive();
    };
    const frameAt = (n) => runs[Math.floor(n / chunk)] + (n % chunk); // the n-th frame to encode
    const pump = async () => {
      if (pumping) return;
      pumping = true;
      try {
        for (let i; wrote < needed && ready.has(i = frameAt(wrote));) {
          const bufs = ready.get(i);
          ready.delete(i); wrote++; wake();
          if (!enc || i >= enc.s.to) enc = startSegment(todo.find((s) => i >= s.from && i < s.to));
          for (const b of bufs) await write(b);
          if (i === enc.s.to - 1) { enc.p.stdin.end(); finishing.push(enc.finished); }
        }
      } finally { pumping = false; }
    };
    let lastLog = Date.now();
    const tr = Date.now();
    // Watchdog: a browser that hangs on a frame for stallTimeout (or crashes) is killed and replaced, and its run is
    // retried from the frame it was on, `retries` times at most.
    const guard = (p, what) => { let timer; return Promise.race([p, new Promise((_, fail) => { timer = setTimeout(() => fail(new Stall(`${what} took longer than ${stallTimeout / 1000} s`)), stallTimeout); })]).finally(() => clearTimeout(timer)); };
    await Promise.all(films.map(async (_, wi) => {
      let pos = -1; // last frame this browser has been through
      try {
        for (let k = wi; k < runs.length; k += count) {
          const start = runs[k], end = Math.min(frames, start + chunk);
          while (!failed && k * chunk - wrote >= ahead) await new Promise((ok) => { wake = ok; setTimeout(ok, 100); });
          if (failed) return;
          for (let i = start, tries = 0; i < end;) {
            const f = films[wi];
            try {
              if (i > pos + 1) {
                // catch up: the timelines through the skipped frames without painting, then PRE_ROLL painted frames so the
                // compositor is in the state a continuous render would have (without them the run's first frames differ slightly)
                const painted = Math.min(PRE_ROLL, i - pos - 1), quiet = i - pos - 1 - painted;
                if (quiet > 0) await guard(f.advance(Array.from({ length: quiet }, (_, j) => timesFor(pos + 1 + j)).flat()), 'catching up');
                for (let j = i - painted; j < i; j++) for (const t of timesFor(j)) await guard(f.seek(t), 'a seek');
              }
              for (; i < end; i++) {
                const bufs = [];
                for (const t of timesFor(i)) {
                  await guard(f.seek(t), 'a seek');
                  if (f.errors.length && !allowPageErrors) throw new FmError(`the page reported an error at ${t.toFixed(2)}s:\n  ${[...new Set(f.errors)].slice(0, 6).join('\n  ')}`);
                  bufs.push(await guard(f.shot(), 'a picture'));
                }
                if (onFrame) onFrame(i, bufs);
                ready.set(i, bufs);
                pos = i;
                await pump();
              }
            } catch (e) {
              if (failed || !lost(e)) throw e;
              const where = `frame ${i} (${(i / fps).toFixed(2)}s)`;
              if (++tries > retries) throw new FmError(`browser ${wi + 1} failed ${tries} times at ${where}: ${e.message} — the page hangs there (an FM.ready that never settles, a huge image, a loop in a callback)`);
              onWarn(`browser ${wi + 1} at ${where}: ${e.message} — restarted it, retrying frames ${i}-${end - 1} (${tries}/${retries})`);
              await f.close({ fast: true }).catch(() => {});
              films[wi] = await open(false);
              for (const [id, table] of clips) await films[wi].setFrames(id, table);
              restarts++; pos = -1;
            }
          }
          if (Date.now() - lastLog > 2000) { onLog(`frame    ${wrote}/${needed}  ${(wrote / ((Date.now() - tr) / 1000)).toFixed(1)} fps`); lastLog = Date.now(); }
        }
      } catch (e) { failed = failed || e; wake(); throw e; }
    }));
    await pump();
    await Promise.all(finishing);
    await saving;
    stats.renderSeconds = (Date.now() - tr) / 1000;
    stats.renderedFrames = needed;
    if (restarts) stats.restarts = restarts;
    onLog(`encoded  ${at()}`);
    // the segments, joined as they are
    const list = join(tmp, 'segments.txt');
    writeFileSync(list, segs.map((s) => `file '${join(store, s.file).replace(/'/g, "'\\''")}'`).join('\n'));
    run('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', ...(ext === 'webm' ? [] : ['-movflags', '+faststart']), picture], 'could not join the segments');

    const es = await films[0].stats();
    Object.assign(stats, { engine: es, workers: count });
    const stalls = films.reduce((n, f) => n + f.stalls, 0);
    if (stalls) onWarn(`${stalls} screenshot(s) had to be asked for again (the machine is very busy); the frames are complete`);
    const errors = films.flatMap((f) => f.errors);
    for (const w of new Set((await Promise.all(films.map((f) => f.stats()))).flatMap((x) => x.warnings))) onWarn(`video ${w}: the clip is shorter than its data-duration — it holds the last frame`);
    if (errors.length && !allowPageErrors) throw new FmError(`the page reported errors:\n  ${[...new Set(errors)].slice(0, 6).join('\n  ')}`);
    if (errors.length) onWarn(`${new Set(errors).size} page error(s) ignored (--allow-page-errors): ${[...new Set(errors)][0]}`);

    // Count the frames before anything else touches the picture: exactly one per frame time, or the render failed.
    const probe = run('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', picture]);
    const got = Number(/\d+/.exec(probe.stdout)?.[0]);
    if (got !== frames) throw new FmError(`expected ${frames} frames, the picture has ${probe.stdout.trim() || 'none'}${probe.stderr ? ` (${lastLine(probe.stderr)})` : ''}`);

    const final = join(tmp, `film.${format}`);
    const mux = await sound;
    if (format === 'gif') makeGif(picture, final, fps);
    else if (mux.mode === 'none') copyFileSync(picture, final);
    else run('ffmpeg', ['-v', 'error', '-y', '-i', picture, '-i', soundFile, '-map', '0:v', '-map', '1:a', '-c', 'copy', ...(format === 'webm' ? [] : ['-movflags', '+faststart']), final], 'could not put the sound under the picture'); // both streams already encoded
    if (mux.loudness) stats.loudness = mux.loudness;
    if (mux.master) stats.master = mux.master;
    stats.audio = mux.mode;
    onLog(`muxed    ${at()}`);
    if (verify) verify(final); // a file that fails its check never reaches out/
    mkdirSync(join(out, '..'), { recursive: true });
    copyFileSync(final, out); // a .part path: render() renames it once complete
    rmSync(store, { recursive: true, force: true }); // delivered: nothing left to resume
    stats.totalSeconds = (Date.now() - t0) / 1000;
    stats.frames = frames;
    return { out, stats, frames };
  } catch (e) {
    // the segment being written is dropped; those already complete are finished and recorded for the next run
    for (const p of live) if (!p.stdin.writableEnded) try { p.kill('SIGKILL'); } catch { /* gone */ }
    stopSound.abort();
    await Promise.allSettled(finishing);
    throw e;
  } finally {
    if (process.env.FM_CPU) { // measuring: CPU seconds of every browser process group and the encoder
      const rows = run('ps', ['-Ao', 'pgid=,time=,comm=']).stdout.split('\n').map((l) => l.trim().split(/\s+/));
      const sec = (t) => t.split(':').reduce((a, x) => a * 60 + Number(x), 0);
      const groups = new Set(films.map((f) => String(f.pid)));
      onLog(`cpu      browsers ${rows.filter((r) => groups.has(r[0])).reduce((a, r) => a + sec(r[1]), 0).toFixed(1)}s`);
    }
    await closeAll(films);
    // Windows: a browser can hold files in tmp for a moment after close(); retry, and never let cleanup hide the real result
    try { rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (err) { onWarn(`could not remove ${tmp}: ${err.code || err.message}`); }
    forgetTmp();
  }
}

// Two passes: a palette made from this film's own colours, then the picture mapped onto it.
function makeGif(picture, out, fps) {
  const palette = join(picture, '..', 'palette.png');
  run('ffmpeg', ['-v', 'error', '-y', '-i', picture, '-vf', 'palettegen=max_colors=256:stats_mode=diff', palette], 'could not make the GIF palette');
  run('ffmpeg', ['-v', 'error', '-y', '-i', picture, '-i', palette, '-lavfi', `fps=${Math.min(fps, 50)}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`, '-loop', '0', out], 'could not write the GIF');
}

const ALPHA = ['mov', 'webm'];

// The next free version. The render goes to <name>.part (claimed exclusively: two renders never pick the same version)
// and is renamed once complete, so a render that dies leaves no half film behind.
export function nextOutput(project, ext) {
  const dir = join(project.root, 'out');
  mkdirSync(dir, { recursive: true });
  const base = basename(project.root);
  const top = Math.max(0, ...readdirSync(dir).map((f) => (f.startsWith(`${base}-v`) ? parseInt(f.slice(base.length + 2), 10) || 0 : 0)));
  for (let v = top + 1; ; v++) {
    const file = join(dir, `${base}-v${v}.${ext}`);
    if (existsSync(file)) continue;
    try { writeFileSync(file + '.part', '', { flag: 'wx' }); return file; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
}

// --transparent: an overlay for an editor (ProRes 4444 MOV or VP9 WebM with alpha), no sound; a boolean variable
// `transparent` is set to true for the render, and the result is checked for alpha.
export async function render(project, { format, fps, out, transparent = false, blur = 1, video = 'extract', workers, frameFormat, tune = {}, allowPageErrors = false, prepare = null, onLog = () => {}, onNote = onLog, onWarn = () => {} } = {}) {
  const { html } = readSource(project);
  // --out film.gif with no --format: the extension says it
  format = format || FORMATS.find((f) => out?.toLowerCase().endsWith('.' + f)) || (transparent ? 'mov' : 'mp4');
  fps = Number(fps || rootNumber(html, 'fps') || 30); // the frame rate the root asks for, else 30
  if (!FORMATS.includes(format)) throw new FmError(`format must be one of ${FORMATS.join(', ')}`);
  if (transparent && !ALPHA.includes(format)) throw new FmError(`--transparent needs a format with alpha: ${ALPHA.join(' or ')} (${format} has none)`);
  if (![24, 25, 30, 50, 60].includes(Number(fps))) throw new FmError('fps must be 24, 25, 30, 50 or 60');
  // --blur N: N subframes averaged per frame (a film camera's open shutter); `--blur` alone: as many as fit, up to 8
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
  onLog(`done     ${r.stats.renderedFrames} of ${r.frames} frames rendered in ${r.stats.renderSeconds.toFixed(1)}s (${(r.stats.renderedFrames / r.stats.renderSeconds).toFixed(1)} fps), total ${r.stats.totalSeconds.toFixed(1)}s, workers ${r.stats.workers}, sound ${r.stats.audio}${r.stats.loudness?.lufs != null ? `, ${r.stats.loudness.lufs} LUFS` : ''}${r.stats.master ? ` (voice + bed levelled to -14 LUFS: ${r.stats.master.gain >= 0 ? '+' : ''}${r.stats.master.gain} dB, true peak ${r.stats.master.peak} dBTP)` : ''}`);
  mkdirSync(project.om, { recursive: true });
  writeFileSync(join(project.om, 'renders.jsonl'), JSON.stringify({ at: new Date().toISOString(), out: target, token, fps, format, video, workers: r.stats.workers, seconds: r.stats.totalSeconds, scenes: r.stats.scenes, ...(r.stats.tracks?.length ? { tracks: r.stats.tracks } : {}), ...(r.stats.master ? { master: r.stats.master } : {}), ...(blur > 1 ? { blur } : {}), ...(transparent ? { transparent: true } : {}) }) + '\n', { flag: 'a' });
  onRendered(target, { root: project.root, duration: r.frames / fps, lufs: r.stats.loudness?.lufs, onWarn });
  return target;
}

// FM_ON_RENDER: a command run after each finished render (a notification, an upload…). The values reach it only as
// environment variables (FM_FILE, FM_PROJECT, FM_DURATION, FM_SUMMARY), never inside the command line; a hook that
// fails or hangs (20 s) is a warning, the film is already written.
export function onRendered(file, { root, duration, lufs, onWarn = () => {}, command = process.env.FM_ON_RENDER, timeout = 20000 }) {
  if (!command?.trim()) return;
  const mb = (statSync(file).size / 1e6).toFixed(1);
  const summary = `${mb} MB, ${duration.toFixed(1)} s${lufs != null ? `, ${lufs} LUFS` : ''}`;
  const env = { ...process.env, FM_FILE: resolve(file), FM_PROJECT: resolve(root), FM_DURATION: duration.toFixed(2), FM_SUMMARY: summary };
  const r = spawnSync(command, { shell: true, env, timeout, stdio: ['ignore', 2, 'pipe'], encoding: 'utf8' });
  if (r.error || r.status !== 0) onWarn(`FM_ON_RENDER ${r.error?.code === 'ETIMEDOUT' ? `still running after ${timeout / 1000}s, stopped` : r.error ? r.error.message : `exited with ${r.status ?? r.signal}`}${r.stderr?.trim() ? `: ${lastLine(r.stderr)}` : ''}`);
}

// Make sure an overlay really is see-through: an alpha pixel format, and a middle frame that is not opaque
// everywhere (the usual mistake is a painted html/body/root background).
function checkOverlay(target, switchVar, onWarn) {
  const probe = run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=pix_fmt:format=duration', '-of', 'json', target]);
  const info = JSON.parse(probe.stdout || '{}');
  const pix = info.streams?.[0]?.pix_fmt || '';
  // VP9 keeps alpha in a side stream that ffprobe reports as plain yuv420p; the encoder setting is the guarantee there
  if (!/\.webm$/i.test(target) && !/^(yuva|gbrap|rgba|bgra|argb|abgr|ya)/.test(pix)) throw new FmError(`${target} has no alpha channel (pixel format ${pix || 'unknown'})`);
  const mid = String((Number(info.format?.duration) || 0) / 2);
  const a = run('ffmpeg', ['-v', 'error', ...(/\.webm$/i.test(target) ? ['-c:v', 'libvpx-vp9'] : []), '-ss', mid, '-i', target, '-vf', 'alphaextract,scale=96:-1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], null, { encoding: 'buffer' });
  const px = a.stdout || Buffer.alloc(0);
  if (a.status === 0 && px.length && px.every((v) => v === 255)) {
    onWarn(`the overlay is opaque at ${Number(mid).toFixed(1)}s — give html, body and the root element a transparent background${switchVar ? '' : ' (or declare a boolean variable "transparent" that does it; --transparent sets it to true)'}`);
  }
}
