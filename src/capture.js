// Load a composition in Chrome, seek, wait until the page is settled, take a picture. Rendering, stills and checks
// share this one path, so what you look at is what gets rendered.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, NO_CHROME } from './browser.js';
import { launch, newPage } from './cdp.js';
import { FmError, rootNumber } from './project.js';

export const ENGINE = join(dirname(fileURLToPath(import.meta.url)), '..', 'runtime', 'engine.js');

// BeginFrame capture, chrome-headless-shell only: the page paints when asked and the picture comes back with that very
// frame (measured ~1.5x faster than Page.captureScreenshot, same pixels). Nothing paints by itself, so it needs a seek
// that does not wait for requestAnimationFrame (paintWaits 0) and frames from images (video extract).
export const canBeginFrame = (exe) => /headless[-_ ]shell/i.test(basename(exe || ''));
const BEGIN_FRAME_FLAGS = ['--deterministic-mode', '--enable-begin-frame-control', '--disable-new-content-rendering-timeout', '--disable-threaded-animation', '--disable-threaded-scrolling'];

// file: an index.html on disk. Returns a handle; always call close().
//   video: 'extract' (frames from images, default) | 'seek' (the browser's own decoder)
//   variables: overrides for the composition's variables; transparent: clear page background
//   size: [w, h] viewport (default: the root element's data-width/height, else 1920x1080)
//   lenient: any page, not only a composition — no timeline is fine (stills of direction pages, palette sheets)
//   html: use this source instead of the file's (relative paths still resolve next to the file) — fm sound probes the text it is about to write
//   beginFrame: capture through BeginFrame when the browser and settings allow it (see canBeginFrame)
export async function openFilm(file, { chrome = findChrome(), transport = 'pipe', video = 'extract', variables = null, transparent = false, size = null, lenient = false, html: override = null, chromeArgs = [], paintWaits = 2, shotFormat = null, beginFrame = false, bootTimeout = 120_000, onLog = () => {} } = {}) {
  if (!chrome) throw new FmError(NO_CHROME);
  const html = override ?? readFileSync(file, 'utf8');
  let scratch = null, target = file;
  if (override != null) {
    scratch = mkdtempSync(join(tmpdir(), 'fm-page-'));
    target = join(scratch, 'page.html');
    const base = `<base href="${pathToFileURL(dirname(file) + '/').href}">`;
    writeFileSync(target, /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, (m) => m + base) : /<!doctype[^>]*>/i.test(html) ? html.replace(/<!doctype[^>]*>/i, (m) => m + base) : base + html);
  }
  const [width, height] = size || [rootNumber(html, 'width') || 1920, rootNumber(html, 'height') || 1080];
  const bf = beginFrame && canBeginFrame(chrome) && paintWaits === 0 && video === 'extract' && !lenient;

  let conn;
  try { conn = await launch(chrome, { transport, args: [`--window-size=${width},${height}`, ...(bf ? BEGIN_FRAME_FLAGS : []), ...chromeArgs] }); } catch (e) { if (scratch) rmSync(scratch, { recursive: true, force: true }); throw e; }
  const errors = [];
  let page, info, onLoad = () => {};
  // Navigate and wait for the start-up handshake: ready, or a reason it cannot start. Under BeginFrame the page is
  // given frames until then (nothing loads or lays out without them).
  const load = async () => {
    let loading = bf, timer;
    const pumped = (async () => { while (loading && !conn.closed) { await page.send('HeadlessExperimental.beginFrame', {}, 5000).catch(() => {}); await new Promise((ok) => setTimeout(ok, 16)); } })();
    try {
      const loaded = new Promise((ok) => { onLoad = ok; });
      const nav = await page.send('Page.navigate', { url: pathToFileURL(target).href });
      if (nav.errorText) throw new FmError(`could not open ${file}: ${nav.errorText}`);
      // a page whose load event never comes (a resource that hangs) fails instead of waiting forever
      try { await Promise.race([loaded, new Promise((_, fail) => { timer = setTimeout(() => fail(new FmError(`${file} did not finish loading within ${bootTimeout / 1000} s`)), bootTimeout); })]); } finally { clearTimeout(timer); }
      const state = await page.evaluate(`new Promise((ok) => { const t0 = Date.now(); (function poll() {
        if (window.__fmReady === true) return ok({ ready: true });
        if (window.__fmBootFailed) return ok({ failed: window.__fmBootFailed });
        if (Date.now() - t0 > ${bootTimeout}) return ok({ failed: 'the page never became ready' });
        setTimeout(poll, 20); })(); })`, { ms: bootTimeout + 5000 });
      if (state.failed) throw new FmError(`the composition did not start: ${state.failed}${errors.length ? `\n  ${errors.slice(0, 5).join('\n  ')}` : ''}`);
      info = await page.evaluate('window.__fmEngine.info()');
    } finally { loading = false; await pumped; } // one frame at a time: the last one must be done before a picture is asked for
  };
  try {
    page = await newPage(conn, { beginFrameControl: bf });
    page.on('Runtime.exceptionThrown', (p) => errors.push(`pageerror: ${p.exceptionDetails?.exception?.description?.split('\n')[0] || p.exceptionDetails?.text}`));
    page.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') errors.push(`console.error: ${(p.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`); });
    page.on('Log.entryAdded', (p) => { if (p.entry?.level === 'error') errors.push(`${p.entry.source}: ${p.entry.text}${p.entry.url ? ` (${p.entry.url})` : ''}`); });
    page.on('Page.loadEventFired', () => onLoad());
    await Promise.all([page.send('Page.enable'), page.send('Runtime.enable'), page.send('Log.enable')]);
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    if (transparent) await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    const boot = `window.__fmConfig=${JSON.stringify({ video, lenient, paintWaits, transparent })};window.__fmVariables=${JSON.stringify(variables || {}).replace(/</g, '\\u003c')};\n` + readFileSync(ENGINE, 'utf8');
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: boot });
    await load();
  } catch (e) {
    await conn.close();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
    throw e;
  }
  onLog(`browser  ${chrome} (${conn.transport}${bf ? ', BeginFrame' : ''})`);

  let stalls = 0;
  return {
    get stalls() { return stalls; },
    get info() { return info; },
    width, height, errors, transport: conn.transport, pid: conn.pid, beginFrame: bf, imageCodec: (shotFormat || (conn.transport === 'pipe' ? 'png' : 'jpeg')) === 'png' ? 'png' : 'mjpeg',
    media: () => page.evaluate('window.__fmEngine.media()'),
    setFrames: (id, table) => page.evaluate(`window.__fmEngine.setFrames(${JSON.stringify(id)}, ${JSON.stringify(table)})`),
    stats: () => page.evaluate('window.__fmEngine.stats()'),
    evaluate: (expr, opts) => page.evaluate(expr, opts),
    send: (method, params) => page.send(method, params),
    // Seek and wait until the frame is painted. A page that never settles fails here, not silently.
    seek: (t) => page.evaluate(`window.__fmEngine.seek(${t})`, { ms: 60_000 }),
    advance: (times) => page.evaluate(`window.__fmEngine.advance(${JSON.stringify(times)})`),
    // The current frame as an image Buffer. clip: { x, y, width, height, scale } crops (fm look --zoom).
    async shot({ format = shotFormat || (conn.transport === 'pipe' ? 'png' : 'jpeg'), quality = shotFormat === 'jpeg' ? 95 : 100, clip = null } = {}) {
      // PNG carries alpha (optimizeForSpeed: ~3x faster); over the WebSocket large PNGs can drop the connection: JPEG there
      const enc = { format, ...(format === 'jpeg' ? { quality } : { optimizeForSpeed: true }) };
      if (bf && !clip) { // a frame with no picture (nothing to draw yet) is asked for again; a third miss fails
        for (let attempt = 1; ; attempt++) {
          const r = await page.send('HeadlessExperimental.beginFrame', { screenshot: enc }, 15_000);
          if (r.screenshotData) return Buffer.from(r.screenshotData, 'base64');
          if (attempt >= 3) throw new FmError('the browser drew no picture for this frame');
          stalls++;
        }
      }
      const params = { ...enc, fromSurface: true, captureBeyondViewport: false, ...(clip ? { clip: { scale: 1, ...clip } } : {}) };
      // a very busy compositor can drop a screenshot request: ask again after two painted frames; a third miss fails
      for (let attempt = 1; ; attempt++) {
        try { return Buffer.from((await page.send('Page.captureScreenshot', params, 15_000)).data, 'base64'); } catch (e) {
          if (attempt >= 3 || !/timed out/.test(e.message)) throw e;
          stalls++;
          await page.evaluate('new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)))', { ms: 15_000 });
        }
      }
    },
    // A fresh document, as after a reload (footage tables must be handed over again).
    reload: load,
    async close(opts) { await conn.close(opts); if (scratch) rmSync(scratch, { recursive: true, force: true }); },
  };
}

// A few pictures of one page: times = seconds to seek to (null = as loaded), or a function of the film's info that
// returns them. Returns [{ t, png }].
// clip: { x, y, width, height, scale } crops each shot (a close-up of a spot).
export async function capture(file, { times = [null], clip = null, ...open } = {}) {
  const film = await openFilm(file, { video: 'seek', ...open }); // a handful of frames: the browser's own video decoder is fine
  try {
    const shots = [];
    if (typeof times === 'function') times = times(film.info); // times that depend on the film (its scene labels)
    for (const t of times) {
      if (t != null && film.info.timelines.length) await film.seek(t);
      shots.push({ t, png: await film.shot({ format: 'png', clip }) });
    }
    return { info: film.info, shots, errors: film.errors.slice() };
  } finally { await film.close(); }
}
