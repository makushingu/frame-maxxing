// `fm studio`: a loopback server that shows the project in the om player, writes direct edits
// back into index.html, and turns "point at the frame" into inbox comments for the agent.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, watch } from 'node:fs';
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FmError, listHistory, readSource, scan, readVariables, setVariables, snapshot, undo, writeSource } from './project.js';
import { addComment, comments, setStatus } from './inbox.js';
import { render } from './render.js';

const PKG = resolve(fileURLToPath(import.meta.url), '../..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.txt': 'text/plain; charset=utf-8' };

const STATIC = {
  '/_fm/player.js': join(PKG, 'runtime/player.js'),
  '/_fm/engine.js': join(PKG, 'runtime/engine.js'),
};

export function startStudio(project, { port = 4848, host = '127.0.0.1', lang = process.env.FM_LANG } = {}) {
  const csrf = randomBytes(16).toString('hex');
  const clients = new Set();
  let renderJob = null;

  const broadcast = (event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  };

  const state = () => {
    const { html, token } = readSource(project);
    return { name: project.root.split(sep).pop(), root: project.root, token, scan: scan(html), variables: readVariables(html), comments: comments(project), history: listHistory(project).length, render: renderJob };
  };

  // Every distinct version of index.html we see is kept, whoever wrote it, so undo also covers agent edits.
  snapshot(project, readSource(project).html, 'opened');
  let timer = null;
  const pendingKinds = new Set();
  const watcher = watch(project.root, { recursive: true }, (_, name) => {
    if (!name) return;
    const rel = name.split(sep).join('/');
    if (rel.startsWith('.fm/')) { if (rel === '.fm/inbox.jsonl') pendingKinds.add('inbox'); else return; }
    else if (rel.startsWith('out/') || rel.startsWith('snapshots/') || rel.startsWith('.git/') || rel.endsWith('.fm-tmp') || rel.startsWith('node_modules/')) return;
    else pendingKinds.add('source');
    clearTimeout(timer);
    timer = setTimeout(() => {
      const kinds = [...pendingKinds]; pendingKinds.clear();
      try {
        if (kinds.includes('source')) {
          const { html, token } = readSource(project);
          const working = comments(project).find((c) => c.status === 'working');
          snapshot(project, html, working ? `agent for ${working.id}: ${working.text.slice(0, 40)}` : 'edited outside the studio');
          broadcast('source', { token, scan: scan(html), variables: readVariables(html), history: listHistory(project).length });
        }
        if (kinds.includes('inbox')) broadcast('inbox', { comments: comments(project) });
      } catch (e) { broadcast('problem', { message: e.message }); }
    }, 120);
  });

  const send = (res, status, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  const readJson = (req) => new Promise((ok, fail) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 1e6) { fail(new FmError('request too large', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks)) : {}); } catch { fail(new FmError('invalid JSON')); } });
  });

  const serveFile = (res, file, inject) => {
    if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, { error: 'not found' });
    if (inject) {
      // The preview gets the engine injected before the composition's own scripts, the way the renderer does it;
      // the user's source never has to reference it.
      let html = readFileSync(file, 'utf8');
      html = injectRuntime(html, '/_fm/engine.js');
      return send(res, 200, html, TYPES['.html']);
    }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    createReadStream(file).pipe(res);
  };

  const server = createServer(async (req, res) => {
    try {
      const hostOk = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`].includes(req.headers.host);
      if (!hostOk) throw new FmError('invalid host', 403);
      const url = new URL(req.url, 'http://local');
      let path;
      try { path = decodeURIComponent(url.pathname); } catch { throw new FmError('bad path'); }

      if (req.method === 'POST') {
        if (req.headers['x-fm-token'] !== csrf) throw new FmError('missing studio token', 403);
        const body = await readJson(req);
        if (path === '/api/vars') {
          const { html } = readSource(project);
          const token = writeSource(project, setVariables(html, body.values || {}), body.token, 'studio: ' + Object.keys(body.values || {}).join(', '));
          return send(res, 200, { token });
        }
        if (path === '/api/comments') return send(res, 200, addComment(project, body));
        const m = /^\/api\/comments\/([\w-]+)\/(cancel|reopen)$/.exec(path);
        if (m) { setStatus(project, m[1], m[2], body.note || ''); return send(res, 200, { ok: true }); }
        if (path === '/api/undo') return send(res, 200, undo(project));
        if (path === '/api/render') {
          if (renderJob?.status === 'running') throw new FmError('a render is already running', 409);
          renderJob = { status: 'running', started: Date.now(), format: body.format || 'mp4', log: [] };
          broadcast('render', renderJob);
          render(project, { format: body.format, fps: body.fps || undefined, onLog: (line) => { renderJob.log = [...renderJob.log.slice(-30), line]; broadcast('render', renderJob); } })
            .then((out) => { renderJob = { ...renderJob, status: 'done', out, finished: Date.now() }; broadcast('render', renderJob); })
            .catch((e) => { renderJob = { ...renderJob, status: 'failed', error: e.message }; broadcast('render', renderJob); });
          return send(res, 202, renderJob);
        }
        throw new FmError('unknown endpoint', 404);
      }

      if (path === '/') {
        const html = readFileSync(join(PKG, 'studio/index.html'), 'utf8').replace('<!--FM_BOOT-->', `<script>window.FM_BOOT=${JSON.stringify({ csrf, lang: lang || undefined })}</script>`);
        return send(res, 200, html, TYPES['.html']);
      }
      if (path === '/api/state') return send(res, 200, state());
      if (path === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        res.write(`event: hello\ndata: {}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (STATIC[path]) return serveFile(res, STATIC[path]);
      if (path.startsWith('/_fm/')) return serveFile(res, safeJoin(join(PKG, 'studio'), path.slice(5)));
      if (path.startsWith('/out/')) return serveFile(res, safeJoin(project.root, path.slice(1), true));
      if (path.startsWith('/p/')) {
        const rel = path.slice(3) || 'index.html';
        return serveFile(res, safeJoin(project.root, rel, true), rel === 'index.html');
      }
      throw new FmError('not found', 404);
    } catch (e) {
      send(res, e.status || 500, { error: e.message });
    }
  });

  return new Promise((ok, fail) => {
    server.on('error', fail);
    server.listen(port, host, () => {
      const close = () => { watcher.close(); for (const c of clients) c.end(); server.close(); };
      ok({ url: `http://${host === '127.0.0.1' ? 'localhost' : host}:${server.address().port}/`, close, server });
    });
  });
}

// A file under base, never outside it; noFm: and never in .fm/ (checked after normalising: "x/../.fm" or ".fm\\" on Windows)
function safeJoin(base, rel, noFm = false) {
  const full = normalize(join(base, rel)), r = relative(base, full);
  if (!r || r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) throw new FmError('outside project', 403);
  if (noFm && r.split(sep)[0] === '.fm') throw new FmError('not served', 404);
  return full;
}

// The engine goes in first, before the composition's own scripts (after the doctype: never before it, or quirks mode).
function injectRuntime(html, src) {
  const tag = `<script>window.__fmConfig={video:"live",lenient:true}</script><script src="${src}"></script>`;
  if (/<head(\s[^>]*)?>/i.test(html)) return html.replace(/<head(\s[^>]*)?>/i, (m) => m + tag);
  return /^\s*<!doctype[^>]*>/i.test(html) ? html.replace(/^\s*<!doctype[^>]*>/i, (m) => m + tag) : tag + html;
}
