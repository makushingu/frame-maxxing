// framemaxxing tween: a small, deterministic timeline for films (the GSAP-style API most films need).
//   const tl = FM.timeline({ defaults: { ease: 'power3.out', duration: .6 } });
//   tl.fromTo('.title', { opacity: 0, y: 40 }, { opacity: 1, y: 0, stagger: .05 }, .2).addLabel('scene:end', 3);
//   window.__timelines.film = tl;
// Every frame is a pure function of the time: seek(t) gives the same picture forwards, backwards or out of order.
(function () {
  const FM = (window.FM = window.FM || {});
  if (FM.timeline) return;

  // ---------- eases ----------
  const pow = (p) => (t) => Math.pow(t, p);
  const BASE = {
    none: (t) => t, linear: (t) => t, power0: (t) => t,
    power1: pow(2), quad: pow(2), power2: pow(3), cubic: pow(3), power3: pow(4), quart: pow(4), power4: pow(5), quint: pow(5), strong: pow(5),
    sine: (t) => 1 - Math.cos((t * Math.PI) / 2),
    expo: (t) => (t ? Math.pow(2, 10 * (t - 1)) : 0),
    circ: (t) => 1 - Math.sqrt(1 - t * t),
    back: (t, s = 1.70158) => t * t * ((s + 1) * t - s),
    elastic: (t, a = 1, p = 0.3) => { if (t === 0 || t === 1) return t; a = Math.max(1, a); const s = (p / (2 * Math.PI)) * Math.asin(1 / a); return -(a * Math.pow(2, 10 * (t - 1)) * Math.sin(((t - 1 - s) * 2 * Math.PI) / p)); },
    bounce: (t) => 1 - bounceOut(1 - t),
  };
  function bounceOut(t) {
    const n = 7.5625, d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) return n * (t -= 1.5 / d) * t + 0.75;
    if (t < 2.5 / d) return n * (t -= 2.25 / d) * t + 0.9375;
    return n * (t -= 2.625 / d) * t + 0.984375;
  }
  const easeCache = new Map();
  // 'power3.out', 'back.inOut(2)', 'elastic.out(1, .4)', 'steps(6)', a function, or nothing (power1.out)
  function parseEase(e) {
    if (typeof e === 'function') return e;
    const key = String(e == null ? 'power1.out' : e).replace(/\s+/g, '');
    if (easeCache.has(key)) return easeCache.get(key);
    const m = /^([a-z]+\d?)(?:\.(in|out|inOut))?(?:\(([^)]*)\))?$/i.exec(key);
    let fn;
    if (m && m[1] === 'steps') { const n = Math.max(1, parseInt(m[3], 10) || 1); fn = (t) => Math.min(1, Math.floor(t * n) / n); }
    else if (m && BASE[m[1]]) {
      const args = (m[3] || '').split(',').filter(Boolean).map(Number), f = (t) => BASE[m[1]](t, ...args), kind = m[2] || 'out';
      fn = kind === 'in' ? f : kind === 'out' ? (t) => 1 - f(1 - t) : (t) => (t < 0.5 ? f(t * 2) / 2 : 1 - f((1 - t) * 2) / 2);
    } else { console.warn(`FM: unknown ease "${e}", using none`); fn = BASE.none; }
    easeCache.set(key, fn);
    return fn;
  }

  // ---------- values ----------
  const TRANSFORM = { x: 0, y: 0, xPercent: 0, yPercent: 0, rotation: 0, rotate: 0, skewX: 0, skewY: 0, scale: 1, scaleX: 1, scaleY: 1 };
  const UNITLESS = /^(opacity|autoAlpha|zIndex|fontWeight|lineHeight|flexGrow|flexShrink|order|scale.*|--.*)$/;
  const CALLBACKS = ['onStart', 'onUpdate', 'onComplete'];
  const SKIP = new Set(['duration', 'ease', 'delay', 'stagger', 'repeat', 'yoyo', 'repeatDelay', 'immediateRender', 'overwrite', 'attr', 'id', 'data', 'paused', 'lazy', 'force3D', 'callbackScope',
    ...CALLBACKS, ...CALLBACKS.map((c) => c + 'Params')]);
  const isEl = (t) => t && typeof t === 'object' && t.nodeType === 1;

  let ctx2d;
  // named and hsl() colours, normalised by the browser's own parser
  function cssColor(v) {
    if (!/^(hsla?\(.*\)|[a-z]+)$/i.test(v) || /^(none|auto|inherit|initial|unset|currentcolor)$/i.test(v) || typeof document === 'undefined' || !document.createElement) return null;
    ctx2d = ctx2d || document.createElement('canvas').getContext('2d');
    ctx2d.fillStyle = '#010203'; ctx2d.fillStyle = v;
    return ctx2d.fillStyle === '#010203' ? null : parseColor(ctx2d.fillStyle);
  }
  function parseColor(v) {
    if (typeof v !== 'string') return null;
    let m = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(v.trim());
    if (m) {
      let h = m[1];
      if (h.length <= 4) h = [...h].map((c) => c + c).join('');
      const n = (i) => parseInt(h.slice(i, i + 2), 16);
      return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
    }
    m = /^rgba?\(([^)]+)\)$/i.exec(v.trim());
    if (m) { const p = m[1].split(/[\s,/]+/).filter(Boolean); return [...p.slice(0, 3).map(parseFloat), p[3] == null ? 1 : parseFloat(p[3]) / (/%$/.test(p[3]) ? 100 : 1)]; }
    return cssColor(v.trim());
  }
  // a value as { n: number[] , unit } or { c: rgba }; strings like "+=40" are relative
  function parse(v) {
    if (typeof v === 'number') return { n: v, unit: null };
    const c = parseColor(v);
    if (c) return { c };
    const m = /^([+-]=)?(-?[\d.]+(?:e-?\d+)?)([a-z%]*)$/i.exec(String(v).trim());
    if (m) return { n: parseFloat(m[2]), unit: m[3] || null, rel: m[1] ? (m[1][0] === '-' ? -1 : 1) : 0 };
    return { s: String(v) };
  }
  const lerp = (a, b, k) => a + (b - a) * k;
  function mixValue(a, b, k) {
    if (b.c) { const ca = a.c || [b.c[0], b.c[1], b.c[2], 0]; return { c: ca.map((x, i) => lerp(x, b.c[i], k)) }; }
    if (b.s != null || a.s != null) return k < 1 ? a : b;
    return { n: lerp(a.n, b.n, k), unit: b.unit || a.unit };
  }

  // ---------- reading and writing a property ----------
  const state = new WeakMap(); // element -> transform components
  // an element's transform starts from what its CSS says (a centring translate(-50%, -50%) is kept, as px)
  function tf(el) {
    let s = state.get(el);
    if (s) return s;
    state.set(el, (s = { ...TRANSFORM }));
    const css = getComputedStyle(el).transform, m = css && css !== 'none' ? new DOMMatrixReadOnly(css) : null;
    if (m && m.is2D) {
      const sx = Math.hypot(m.a, m.b), r = Math.atan2(m.b, m.a), u = Math.cos(r) * m.c + Math.sin(r) * m.d, sy = Math.cos(r) * m.d - Math.sin(r) * m.c;
      Object.assign(s, { x: m.e, y: m.f, rotation: (r * 180) / Math.PI, scaleX: sx, scaleY: sy, skewX: sy ? (Math.atan(u / sy) * 180) / Math.PI : 0 });
    }
    return s;
  }
  function read(target, prop) {
    if (!isEl(target)) return parse(target[prop] == null ? 0 : target[prop]);
    if (prop in TRANSFORM) return { n: tf(target)[prop], unit: null };
    if (prop === 'autoAlpha') prop = 'opacity';
    if (prop.startsWith('attr:')) return parse(target.getAttribute(prop.slice(5)) || 0);
    const cs = getComputedStyle(target), v = prop.startsWith('--') ? cs.getPropertyValue(prop).trim() : cs[prop];
    const p = parse(v === '' || v == null || v === 'auto' || v === 'none' ? 0 : v);
    return p.s != null && /^(transparent|rgba\(0, 0, 0, 0\))$/.test(p.s) ? { c: [0, 0, 0, 0] } : p;
  }
  const fmt = (v, prop) => (v.c ? `rgba(${v.c.slice(0, 3).map(Math.round).join(',')},${+v.c[3].toFixed(4)})` : v.s != null ? v.s : v.n + (v.unit || (UNITLESS.test(prop) ? '' : 'px')));
  function write(target, prop, v, dirty) {
    if (!isEl(target)) { target[prop] = v.c || v.s != null ? fmt(v, prop) : v.n; return; }
    if (prop in TRANSFORM) { tf(target)[prop] = v.n; dirty.add(target); return; }
    if (prop.startsWith('attr:')) { target.setAttribute(prop.slice(5), v.n != null ? v.n : fmt(v, prop)); return; }
    if (prop === 'autoAlpha') { target.style.opacity = v.n; target.style.visibility = v.n <= 0 ? 'hidden' : 'inherit'; return; }
    if (prop.startsWith('--')) target.style.setProperty(prop, fmt(v, prop)); else target.style[prop] = fmt(v, prop);
  }
  function flushTransforms(dirty) {
    for (const el of dirty) {
      const s = tf(el), sx = s.scaleX * s.scale, sy = s.scaleY * s.scale, r = s.rotation + s.rotate;
      el.style.transform = `translate(${s.xPercent}%, ${s.yPercent}%) translate(${s.x}px, ${s.y}px)` + (r ? ` rotate(${r}deg)` : '') + (s.skewX || s.skewY ? ` skew(${s.skewX}deg, ${s.skewY}deg)` : '') + (sx !== 1 || sy !== 1 ? ` scale(${sx}, ${sy})` : '');
    }
  }

  function targetsOf(t) {
    if (typeof t === 'string') return [...document.querySelectorAll(t)];
    if (t == null) return [];
    if (Array.isArray(t) || (typeof t.item === 'function' && 'length' in t)) return [...t].flatMap(targetsOf); // NodeList, HTMLCollection
    return [t];
  }
  function staggerOf(st, i, n) {
    if (!st) return 0;
    if (typeof st === 'number') return st * i;
    const each = st.each != null ? st.each : st.amount != null ? st.amount / Math.max(1, n - 1) : 0;
    const from = st.from === 'center' ? (n - 1) / 2 : st.from === 'end' ? n - 1 : typeof st.from === 'number' ? st.from : 0;
    return each * Math.abs(i - from);
  }

  // ---------- tweens and timelines ----------
  // A tween animates one target; a call fires a function when the playhead passes it. The tweens of one to/from/fromTo
  // call share a group: its callbacks fire once for all its targets, from the first start to the last end.
  class Timeline {
    constructor(vars = {}) {
      this.vars = vars; this.defaults = vars.defaults || {}; this.items = []; this.labels = {}; this._t = 0; this._last = -1; this._prepared = false;
    }
    duration() { let d = 0; for (const it of this.items) if (it.end !== Infinity) d = Math.max(d, it.end); return d; }
    // GSAP-style positions: 2, "+=.5" (after the end), "<" / "<.2" (the previous start), ">" / ">-.1" (its end), "label", "label+=.3"
    _pos(pos) {
      const end = this.duration();
      if (pos == null || pos === '') return end;
      if (typeof pos === 'number') return pos;
      const s = String(pos).trim(), num = (x) => (x ? parseFloat(x.replace('=', '')) || 0 : 0);
      if (s[0] === '<' || s[0] === '>') return (s[0] === '<' ? this._lastStart || 0 : this._lastEnd != null ? this._lastEnd : end) + num(s.slice(1));
      const m = /^(.*?)([+-]=-?[\d.]+)?$/.exec(s);
      if (!m[1]) return end + num(m[2]);
      if (!(m[1] in this.labels)) this.labels[m[1]] = end;
      return this.labels[m[1]] + num(m[2]);
    }
    _tween(targets, from, to, pos, immediate) {
      const v = { ...this.defaults, ...to };
      const list = targetsOf(targets), dur = v.duration != null ? +v.duration : 0.5, ease = parseEase(v.ease);
      const start = this._pos(pos) + (+v.delay || 0);
      if (typeof targets === 'string' && !list.length) console.warn(`FM: "${targets}" matches nothing`);
      const keys = (o) => (o ? [...Object.keys(o).filter((k) => !SKIP.has(k)), ...Object.keys(o.attr || {}).map((k) => 'attr:' + k)] : []);
      const get = (o, k) => (o ? (k.startsWith('attr:') ? (o.attr || {})[k.slice(5)] : o[k]) : null);
      const props = [...new Set([...keys(to), ...keys(from)])];
      const reps = v.repeat === -1 ? Infinity : Math.max(0, v.repeat | 0), cycle = dur + (+v.repeatDelay || 0);
      const grp = { v, start, end: start, targets: list }, total = reps === Infinity ? Infinity : dur + reps * cycle;
      let last = start;
      list.forEach((target, i) => {
        const s = start + staggerOf(v.stagger, i, list.length);
        const tw = { kind: 'tween', target, start: s, end: s + total, dur, reps, cycle, yoyo: !!v.yoyo, ease, props: {}, immediate: from ? v.immediateRender !== false : !!immediate, grp, idx: this.items.length };
        for (const k of props) tw.props[k] = { from: get(from, k) != null ? parse(get(from, k)) : null, to: get(to, k) != null ? parse(get(to, k)) : null };
        this.items.push(tw);
        last = Math.max(last, tw.end === Infinity ? s + dur : tw.end);
        grp.end = Math.max(grp.end, tw.end);
      });
      if (!list.length) { grp.end = start + dur; this.items.push({ kind: 'call', start, end: start + dur, fn: null, grp, idx: this.items.length }); } // a hold: .to({}, { duration })
      this._lastStart = start; this._lastEnd = last; this._prepared = false;
      return this;
    }
    to(t, vars, pos) { return this._tween(t, null, vars, pos); }
    from(t, vars, pos) { const to = {}, from = {}; for (const k in vars) (SKIP.has(k) && k !== 'attr' ? to : from)[k] = vars[k]; return this._tween(t, from, to, pos); }
    fromTo(t, from, to, pos) { return this._tween(t, from, to, pos); }
    set(t, vars, pos) { return this._tween(t, null, { ...vars, duration: 0, ease: 'none' }, pos, true); }
    call(fn, params = [], pos) { const start = this._pos(pos); this.items.push({ kind: 'call', start, end: start, fn: () => fn(...params), idx: this.items.length }); this._lastStart = this._lastEnd = start; return this; }
    addLabel(name, pos) { this.labels[name] = this._pos(pos); return this; }
    add(x, pos) {
      if (typeof x === 'string') return this.addLabel(x, pos);
      if (typeof x === 'function') return this.call(x, [], pos);
      if (x instanceof Timeline) {
        const off = this._pos(pos), groups = new Map();
        const moved = (g) => { if (!groups.has(g)) groups.set(g, { ...g, start: g.start + off, end: g.end + off }); return groups.get(g); };
        for (const it of x.items) this.items.push({ ...it, start: it.start + off, end: it.end + off, idx: this.items.length, ...(it.grp ? { grp: moved(it.grp) } : {}) });
        for (const [k, t] of Object.entries(x.labels)) if (!(k in this.labels)) this.labels[k] = t + off;
        this._lastStart = off; this._lastEnd = off + x.duration(); this._prepared = false;
      }
      return this;
    }
    // resolve every tween's missing and relative values in time order: what the property holds when it starts
    _prepare() {
      const old = this.groups, groups = new Map(); this.groups = groups;
      const sorted = this.items.filter((i) => i.kind === 'tween').sort((a, b) => a.start - b.start || a.idx - b.idx);
      for (const tw of sorted) for (const k of Object.keys(tw.props)) {
        let g = groups.get(tw.target); if (!g) groups.set(tw.target, (g = new Map()));
        // a timeline prepared again (tweens added after it rendered) keeps the values it first read, not the frame it is on
        let list = g.get(k); if (!list) g.set(k, (list = { base: old?.get(tw.target)?.get(k)?.base || read(tw.target, k), tweens: [] }));
        const prev = list.tweens.length ? list.tweens[list.tweens.length - 1] : null, before = prev ? prev.p.to : list.base;
        const p = tw.props[k], rel = (x, base) => (x && x.rel ? { ...x, n: base.n + x.rel * x.n, rel: 0 } : x);
        const fromV = rel(p.from, before) || before;
        list.tweens.push({ tw, p: { from: fromV, to: rel(p.to, fromV) || before } });
      }
      this._prepared = true;
    }
    _progress(tw, t) {
      if (tw.dur <= 0) return t >= tw.start ? 1 : 0;
      const local = t - tw.start;
      if (!tw.reps) return Math.min(1, Math.max(0, local / tw.dur));
      if (t >= tw.end) return tw.yoyo && tw.reps % 2 === 1 ? 0 : 1;
      const n = Math.floor(local / tw.cycle), k = Math.min(1, (local - n * tw.cycle) / tw.dur);
      return tw.yoyo && n % 2 === 1 ? 1 - k : k;
    }
    _render(t) {
      if (!this._prepared) this._prepare();
      const dirty = new Set();
      for (const [target, g] of this.groups) for (const [k, list] of g) {
        let seg = null;
        for (const s of list.tweens) if (s.tw.start <= t) seg = s; else break;
        if (!seg) { const first = list.tweens[0]; write(target, k, first.tw.immediate ? first.p.from : list.base, dirty); continue; }
        write(target, k, mixValue(seg.p.from, seg.p.to, seg.tw.ease(this._progress(seg.tw, t))), dirty);
      }
      flushTransforms(dirty);
      // callbacks, in time order: calls, onStart and onComplete when the playhead passes them forwards; onUpdate whenever
      // the move from the last time to this one touches the group (a jump past either end still draws that end)
      const a = this._last, lo = Math.min(a, t), hi = Math.max(a, t), events = [], seen = new Set();
      for (const it of this.items) {
        if (it.kind === 'call' && it.fn) { if (it.start > a && it.start <= t) events.push([it.start, it.idx, 1, it.fn]); continue; }
        const g = it.grp;
        if (!g || seen.has(g)) continue;
        seen.add(g);
        const fire = (name) => () => g.v[name].apply(g.self || (g.self = { vars: g.v, targets: () => g.targets, progress: () => Math.min(1, Math.max(0, (this._t - g.start) / (g.end - g.start || 1))) }), g.v[name + 'Params'] || []);
        if (g.v.onStart && g.start > a && g.start <= t) events.push([g.start, it.idx, 0, fire('onStart')]);
        if (g.v.onUpdate && lo <= g.end && hi >= g.start) events.push([Math.min(Math.max(t, g.start), g.end), it.idx, 1, fire('onUpdate')]);
        if (g.v.onComplete && g.end > a && g.end <= t) events.push([g.end, it.idx, 2, fire('onComplete')]);
      }
      this._last = t;
      events.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
      for (const e of events) e[3]();
    }
    totalTime(t) { if (!arguments.length) return this._t; this._t = Math.max(0, +t || 0); this._render(this._t); return this; }
    time(t) { return arguments.length ? this.totalTime(t) : this._t; }
    seek(t) { return this.totalTime(typeof t === 'string' ? this.labels[t] || 0 : t); }
    progress(p) { return arguments.length ? this.totalTime(p * this.duration()) : this._t / (this.duration() || 1); }
    totalDuration() { return this.duration(); }
    pause() { return this; } paused() { return true; } play() { return this; } kill() { this.items = []; return this.invalidate(); }
    invalidate() { this._prepared = false; this.groups = null; return this; }
    // the GSAP shape fm check walks to find what moves at a given time
    getChildren() { return this.items.filter((i) => i.kind === 'tween').map((i) => ({ startTime: () => i.start, totalDuration: () => i.end - i.start, timeScale: () => 1, targets: () => [i.target] })); }
  }

  FM.timeline = (vars) => new Timeline(vars);
  FM.parseEase = parseEase;
  // set values now, outside any timeline (initial states)
  FM.set = (t, vars) => { const tl = new Timeline(); tl.set(t, vars, 0); tl.totalTime(0); return tl; };
  FM.Timeline = Timeline;
})();

// framemaxxing helpers: time-driven engines, pickable regions, cues, sound hits, camera.
(function () {
  const FM = (window.FM = window.FM || {});

  // Composition variables (the values the studio inspector edits). Read once at build time.
  // Values arrive typed as declared: a number edited in the studio can come back as the string "1.5".
  FM.vars = () => {
    const v = { ...(window.__fmEngine ? window.__fmEngine.variables() : {}) };
    let decl = [];
    try { decl = JSON.parse(document.documentElement.getAttribute('data-composition-variables') || '[]'); } catch (e) { decl = []; }
    for (const d of decl) {
      if (!d || !(d.id in v)) continue;
      if (d.type === 'number' && typeof v[d.id] === 'string' && v[d.id].trim() !== '' && isFinite(Number(v[d.id]))) v[d.id] = Number(v[d.id]);
      if (d.type === 'boolean' && typeof v[d.id] === 'string') v[d.id] = v[d.id] === 'true';
    }
    return v;
  };

  // Canvas / WebGL engines that draw a whole frame from a time value plug into the film's
  // timeline here: the paused timeline drives a proxy, every seek calls draw(t).
  //   FM.clock(tl, (t) => engine.renderFrame(t), 15)
  // draw(t) runs after every tween of that frame has rendered, so it may read the page and get this frame's state.
  FM.clock = function (tl, draw, duration, at) {
    let t = 0;
    const p = {};
    let seeking = false;
    Object.defineProperty(p, 't', { get: () => t, set: (v) => { t = v; if (!seeking) draw(v); } });
    tl.fromTo(p, { t: 0 }, { t: duration, duration, ease: 'none', immediateRender: false }, at || 0);
    // every seek (time, seek, progress) goes through totalTime
    const totalTime = tl.totalTime;
    tl.totalTime = function () {
      if (!arguments.length) return totalTime.call(this);
      seeking = true;
      let r; try { r = totalTime.apply(this, arguments); } finally { seeking = false; }
      draw(t);
      return r;
    };
    draw(0);
    return tl;
  };

  // Pickable regions for things drawn on a canvas, so people can click them in the studio and
  // comments arrive with an id. box(t) returns [x, y, w, h] in composition pixels, or null when absent.
  //   FM.region('cat', (t) => t < 4 ? [820, 610, 240, 260] : null, 'Cat')
  const regions = new Map();
  FM.region = function (id, box, label) { regions.set(id, { box, label }); return FM; };
  window.__fm = {
    hitTest(x, y, t) {
      let best = null;
      for (const [id, r] of regions) {
        const b = r.box(t);
        if (!b || x < b[0] || y < b[1] || x > b[0] + b[2] || y > b[1] + b[3]) continue;
        if (!best || b[2] * b[3] < best.box[2] * best.box[3]) best = { id, box: b, label: r.label };
      }
      return best;
    },
    boxOf(id, t) { const r = regions.get(id); return r ? r.box(t) : null; },
    regions: () => [...regions.keys()],
    regionLabel: (id) => regions.get(id)?.label ?? null,
  };

  // Word cues from narration: a film with a voice file carries <script type="application/json" id="fm-cues">
  // {"words":[{"word":"cache","start":1.92,"end":2.31}, …]} (word timings from any aligner).
  //   tl.fromTo('#hit', {...}, {...}, FM.cue('cache') - 0.3)   // land the motion as the word is spoken
  let words = null;
  const load = () => {
    if (words) return words;
    const node = document.getElementById('fm-cues');
    words = node ? (JSON.parse(node.textContent).words || []) : [];
    return words;
  };
  const norm = (s) => String(s).replace(/\s+/g, '').toLowerCase();
  FM.cue = function (word, nth, edge) {
    const target = norm(word), list = load();
    let seen = 0;
    for (const w of list) {
      if (norm(w.word) === target || norm(w.word).includes(target)) {
        if (++seen === (nth || 1)) return edge === 'end' ? w.end : w.start;
      }
    }
    throw new Error(`framemaxxing: no cue "${word}"${nth > 1 ? ` #${nth}` : ''} in fm-cues (${list.length} words)`);
  };
  FM.words = () => load().slice();

  // Sound. `fm sound` reads what the composition declares here and renders the soundtrack
  // (assets/sound.wav, <audio id="fm-sound">): music sectioned by the scene labels, effects on the hits.
  //   FM.music({ product: 'devtool', drop: 'reveal' })  // a built-in direction (fm sound --list), or off: true;
  //                                                    // or write the score: <script type="text/vnd.abc" id="fm-score">
  //   tl.to('.card', {...}, FM.sfx('thud', 5.6))      // returns the time, so motion and sound share one line
  //   tl.addLabel('scene:chart', FM.beat(16))         // 16 beats in: scene cuts on the music's grid
  //   FM.music({ src: 'assets/music/track.mp3' })     // a real track instead of the synthesized one (fm sound --music <file>);
  //                                                    // FM.beat / FM.downbeat / FM.drop then follow its real beats
  // Nothing plays in the browser; re-run `fm sound` (or `fm render`, which does it) after timing changes.
  const hits = [];
  let music = {};
  FM.sfx = function (name, at, opts) {
    const t = Number(at);
    if (!(t >= 0)) throw new Error(`framemaxxing: FM.sfx('${name}') needs a time ≥ 0, got ${at}`);
    hits.push({ ...(opts || {}), name: String(name), at: t });
    return t;
  };
  FM.music = function (opts) { music = { ...music, ...(opts || {}) }; return FM; };
  // The track's own beats. With an external track (FM.music({ src })) `fm sound` analyses the file and writes its beat
  // map into <script type="application/json" id="fm-beats">, in film time (offset by `start`, unrolled over loops), so
  // everything below is still a pure function of the file and the declaration. Without it: the fixed tempo.
  //   FM.beat(n)      beat n of the track (fractions interpolate)       tl.addLabel('scene:b', FM.beat(16))
  //   FM.downbeat(n)  bar n's first beat (bar 0 is the first full bar the music shows)
  //   FM.drop(i)      the i-th biggest jump in energy, on a downbeat    tl.addLabel('scene:hero', FM.drop(0))
  //   FM.section(i)   start of the track's i-th loudness section
  // Before `fm sound` has read the track these answer with a plain grid, and are exact after it.
  let beatMap;
  const beatData = () => {
    if (beatMap === undefined) {
      const node = document.getElementById('fm-beats');
      if (!node) return null;
      try { beatMap = JSON.parse(node.textContent); } catch (e) { beatMap = null; }
    }
    return beatMap;
  };
  const beatAt = (beats, n) => {
    const last = beats.length - 1;
    if (n <= 0) return beats[0] + n * (beats[1] - beats[0]);
    if (n >= last) return beats[last] + (n - last) * (beats[last] - beats[last - 1]);
    const i = Math.floor(n);
    return beats[i] + (n - i) * (beats[i + 1] - beats[i]);
  };
  const clean = (d) => d && d.usable && d.beats && d.beats.length > 1 ? d : null;
  FM.beat = function (n, bpm) {
    const d = bpm == null ? clean(beatData()) : null;
    if (d) return beatAt(d.beats, Number(n));
    // a declared track whose beats `fm sound` has not read yet counts at 120 until it has (the map replaces this at once)
    const b = Number(bpm || music.bpm || (beatData() || {}).bpm || (music.src ? 120 : 0));
    if (!(b > 0)) throw new Error('framemaxxing: FM.beat needs a bpm — call FM.music({ bpm }) first');
    return (Number(n) * 60) / b;
  };
  FM.downbeat = function (n) {
    const d = clean(beatData());
    return d && d.downbeats && d.downbeats.length > 1 ? beatAt(d.downbeats, Number(n)) : FM.beat(4 * Number(n));
  };
  FM.drop = function (i) {
    const d = beatData(), k = Number(i) || 0;
    if (!d) return 8 * (k + 1);
    if (!d.drops || !d.drops[k]) throw new Error(`framemaxxing: the track has no drop #${k} (${(d.drops || []).length} found) — fm beats <file> lists them; FM.downbeat(n) or FM.section(i) pick a place by bar`);
    return d.drops[k].t;
  };
  FM.section = function (i) {
    const d = beatData(), k = Number(i) || 0;
    if (!d) return 8 * k;
    if (!d.sections || !d.sections[k]) throw new Error(`framemaxxing: the track has no section #${k} (${(d.sections || []).length} found)`);
    return d.sections[k].start;
  };
  window.__fm.beatData = () => { const d = beatData(); return d ? JSON.parse(JSON.stringify(d)) : null; };
  window.__fm.sound = () => ({ hits: hits.slice(), music: { ...music } });

  // Springs as closed-form step responses: a pure function of time, so any frame renders alone and
  // reverse seeks land in the same state. `bounce` is the overshoot (0 = critically damped, 0.1 = a
  // tiny overshoot, 0.3 = playful). The tween's duration is the settle time.
  //   tl.to('.card', { y: 0, duration: .6, ease: FM.spring(0.12) }, 2.4)
  const zeta = (b) => (b <= 0 ? 1 : -Math.log(b) / Math.sqrt(Math.PI * Math.PI + Math.log(b) ** 2));
  const step = (t, z, w) => {
    if (z >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
    const wd = w * Math.sqrt(1 - z * z);
    return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
  };
  FM.spring = function (bounce) {
    const z = zeta(Math.min(0.9, Math.max(0, Number(bounce) || 0)));
    const w = 6.9 / z; // settles to 0.1% at the end of the tween
    return (p) => (p >= 1 ? 1 : p <= 0 ? 0 : step(p, z, w));
  };
  // The same spring for engines that draw from t (canvas, WebGL): a value that changes target many
  // times is the sum of one step per change. changes = [{ at, to }], sorted by at.
  //   const x = FM.springValue(0, [{ at: 1, to: 300 }, { at: 2.2, to: 120 }], t, { bounce: 0.1, settle: 0.6 })
  FM.springValue = function (from, changes, t, opts) {
    const o = opts || {}, z = zeta(o.bounce || 0), w = 6.9 / z / (o.settle || 0.6);
    let v = from, prev = from;
    for (const c of changes) {
      if (t > c.at) v += (c.to - prev) * step(t - c.at, z, w);
      prev = c.to;
    }
    return v;
  };

  // Seeded randomness: same seed, same film. Math.random would differ between preview and render.
  //   const rnd = FM.random(7); rnd() → [0, 1)
  FM.random = function (seed) {
    let a = (Number(seed) || 1) >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // One camera over one world. Lay every shot out in a single container (the "world"), then move
  // the camera through it instead of cutting between slides. The camera keeps a focus point and a
  // zoom; zoom interpolates in log space, so a 1× → 8× push feels even instead of rushing at the end,
  // and the focus point travels on its own curve, so the thing you push into stays put on screen.
  //   const cam = FM.camera('#world', { width: 1920, height: 1080 });
  //   cam.set({ fit: '#composer', pad: 120 });                            // first frame
  //   cam.to(tl, 1.2, { fit: '#send', pad: 300, duration: .7, ease: 'expo.inOut' });
  //   cam.to(tl, 3.0, { focus: [960, 540], zoom: 1, duration: .9 });       // pull back to the whole world
  // fit: a selector/element framed with `pad` px around it; focus: [x, y] in world px; zoom: number;
  // anchor: where on screen the focus lands (default the centre). cam.region(id) makes the current
  // view pickable in the studio.
  FM.camera = function (world, opts) {
    const o = opts || {};
    const el = typeof world === 'string' ? document.querySelector(world) : world;
    if (!el) throw new Error(`framemaxxing: FM.camera — no element ${world}`);
    const root = document.querySelector('[data-composition-id]');
    const W = o.width || Number(root?.getAttribute('data-width')) || 1920;
    const H = o.height || Number(root?.getAttribute('data-height')) || 1080;
    el.style.transformOrigin = '0 0';
    const state = { fx: W / 2, fy: H / 2, lz: 0, ax: W / 2, ay: H / 2 };
    const apply = () => {
      const s = Math.exp(state.lz);
      el.style.transform = `translate(${state.ax - s * state.fx}px, ${state.ay - s * state.fy}px) scale(${s})`;
    };
    // World coordinates of an element, measured against the world's own box so the current camera
    // pose and the studio's preview scale cancel out.
    const box = (target) => {
      const t = typeof target === 'string' ? el.querySelector(target) || document.querySelector(target) : target;
      if (!t) throw new Error(`framemaxxing: FM.camera — no element ${target}`);
      const wr = el.getBoundingClientRect(), r = t.getBoundingClientRect();
      const k = wr.width / (el.offsetWidth || W);
      return { x: (r.left - wr.left) / k, y: (r.top - wr.top) / k, w: r.width / k, h: r.height / k };
    };
    let plan = { ...state }; // the pose the next move starts from (the live state only changes on seek)
    const pose = (p) => {
      const out = { fx: plan.fx, fy: plan.fy, lz: plan.lz, ax: p.anchor ? p.anchor[0] : plan.ax, ay: p.anchor ? p.anchor[1] : plan.ay };
      if (p.fit) {
        const b = box(p.fit), pad = p.pad == null ? 80 : p.pad;
        out.fx = b.x + b.w / 2; out.fy = b.y + b.h / 2;
        out.lz = Math.log(p.zoom || Math.min(W / (b.w + 2 * pad), H / (b.h + 2 * pad)));
      } else {
        if (p.focus) { out.fx = p.focus[0]; out.fy = p.focus[1]; }
        if (p.zoom) out.lz = Math.log(p.zoom);
      }
      return out;
    };
    const cam = {
      set(p) { Object.assign(state, pose(p || {})); plan = { ...state }; apply(); return cam; },
      // Poses are computed when the timeline is built, from the layout at that moment.
      to(tl, at, p) {
        const target = pose(p || {});
        const proxy = {};
        for (const k of Object.keys(target)) Object.defineProperty(proxy, k, { get: () => state[k], set: (v) => { state[k] = v; apply(); }, enumerable: true });
        tl.fromTo(proxy, { ...plan }, { ...target, duration: p.duration == null ? 0.8 : p.duration, ease: p.ease || 'power3.inOut', immediateRender: false }, Math.max(0, at));
        plan = target;
        return cam;
      },
      zoom: () => Math.exp(state.lz),
      region(id, label) { FM.region(id, () => [0, 0, W, H], label || id); return cam; },
    };
    apply();
    return cam;
  };

  // A camera in 3D. The same poses drive a page (a "world" of DOM layers in CSS 3D: real screenshots,
  // interfaces rebuilt in code, text that stays sharp and pickable) or a Three.js camera.
  // A pose is a point the camera looks at, how far it stands from it and from which side:
  //   target [x, y, z] | '#el', distance, yaw (degrees, + = from the right), pitch (+ = from above),
  //   roll, fov (degrees). fit: '#el' frames an element with `pad` around it. flat: true is the
  //   resting pose of a page — everything at z = 0 lands exactly where the layout put it.
  // Moves interpolate the angles and the distance, so the camera travels on arcs around what it
  // looks at (an orbit, a crane, a swing round) instead of cutting straight through it, and the pose
  // is a pure function of time: any frame can be rendered alone.
  //   Page:  const cam = FM.space('#world', { fov: 35 });   // #world: position absolute, children placed
  //          cam.set({ target: '#app', distance: 2600, yaw: -38, pitch: 22 });   with translate3d/rotate
  //          cam.to(tl, 0.4, { fit: '#app', pad: 80, yaw: -12, pitch: 8, duration: 1.4, ease: 'expo.out' });
  //          cam.to(tl, 3.2, { flat: true, duration: 1, ease: 'power3.inOut' });
  //   Three: const cam = FM.space(camera, { target: [0, 0, 0], distance: 8 });
  //          FM.clock(tl, (t) => { cam.apply(t); renderer.render(scene, camera); }, D);
  //   Both:  cam.attach(camera) also poses a Three camera over the page (page px, y flipped), so a
  //          WebGL layer behind the world moves with it.
  // A page world needs its layers in front of the camera (CSS draws nothing sensible behind it), and
  // preserve-3d on every element between the world and a layer: overflow, filter, opacity < 1 or
  // mix-blend on that path flatten it.
  FM.space = function (subject, opts) {
    const o = opts || {};
    const rad = Math.PI / 180;
    const three = subject && subject.isPerspectiveCamera ? subject : null;
    const root = document.querySelector('[data-composition-id]');
    const W = o.width || Number(root?.getAttribute('data-width')) || 1920;
    const H = o.height || Number(root?.getAttribute('data-height')) || 1080;
    let world = null;
    if (!three) {
      world = typeof subject === 'string' ? document.querySelector(subject) : subject;
      if (!world) throw new Error(`framemaxxing: FM.space — no element ${subject}`);
      if (getComputedStyle(world).position === 'static') world.style.position = 'absolute';
      Object.assign(world.style, { left: '0px', top: '0px', width: W + 'px', height: H + 'px', transformOrigin: '0 0 0', transformStyle: 'preserve-3d' });
      world.parentElement.style.perspectiveOrigin = `${W / 2}px ${H / 2}px`;
    }
    const attached = [];
    const ydown = !three; // page coordinates grow downwards
    const flatDist = (fov) => H / 2 / Math.tan((fov * rad) / 2);
    const fov0 = o.fov || (three ? three.fov : 35);
    let home = three
      ? { x: 0, y: 0, z: 0, dist: 10, yaw: 0, pitch: 0, roll: 0, fov: fov0 }
      : { x: W / 2, y: H / 2, z: 0, dist: flatDist(fov0), yaw: 0, pitch: 0, roll: 0, fov: fov0 };
    // Where an element sits in the world: its layout box carried through the transforms of the
    // positioned elements between it and the world (put transforms on positioned elements).
    const locate = (sel) => {
      const el = typeof sel === 'string' ? (world || document).querySelector(sel) || document.querySelector(sel) : sel;
      if (!el) throw new Error(`framemaxxing: FM.space — no element ${sel}`);
      let m = new DOMMatrix(), n = el;
      while (n && n !== world) {
        const cs = getComputedStyle(n);
        let local = new DOMMatrix().translate(n.offsetLeft || 0, n.offsetTop || 0);
        if (cs.transform && cs.transform !== 'none') {
          const [ox, oy, oz] = cs.transformOrigin.split(' ').map(parseFloat);
          local = local.translate(ox, oy, oz || 0).multiply(new DOMMatrix(cs.transform)).translate(-ox, -oy, -(oz || 0));
        }
        m = local.multiply(m);
        n = n.offsetParent;
      }
      const c = m.transformPoint(new DOMPoint(el.offsetWidth / 2, el.offsetHeight / 2, 0));
      return { x: c.x, y: c.y, z: c.z, w: el.offsetWidth, h: el.offsetHeight };
    };
    let plan = { ...home };
    const pose = (p) => {
      const out = { ...plan };
      if (p.fov != null) out.fov = p.fov;
      if (p.flat) Object.assign(out, { x: W / 2, y: H / 2, z: 0, dist: flatDist(out.fov), yaw: 0, pitch: 0, roll: 0 });
      const tgt = p.fit || p.target;
      if (tgt != null) {
        if (Array.isArray(tgt)) [out.x, out.y, out.z] = [tgt[0], tgt[1], tgt[2] || 0];
        else {
          const b = locate(tgt), pad = p.pad == null ? 80 : p.pad;
          Object.assign(out, { x: b.x, y: b.y, z: b.z });
          if (p.fit) out.dist = Math.max(b.h + 2 * pad, ((b.w + 2 * pad) * H) / W) / 2 / Math.tan((out.fov * rad) / 2);
        }
      }
      if (p.position) {
        const d = [p.position[0] - out.x, p.position[1] - out.y, p.position[2] - out.z];
        out.dist = Math.hypot(...d) || out.dist;
        out.pitch = Math.asin((ydown ? -d[1] : d[1]) / out.dist) / rad;
        out.yaw = Math.atan2(d[0], d[2]) / rad;
      }
      for (const k of ['yaw', 'pitch', 'roll']) if (p[k] != null) out[k] = p[k];
      if (p.distance != null) out.dist = p.distance;
      if (p.dolly != null) out.dist *= p.dolly;
      return out;
    };
    const moves = [];
    const easeOf = (e) => FM.parseEase(e || 'power3.inOut');
    const mix = (a, b, u) => {
      const r = {};
      for (const k of Object.keys(a)) r[k] = k === 'dist' ? Math.exp(Math.log(a[k]) + (Math.log(b[k]) - Math.log(a[k])) * u) : a[k] + (b[k] - a[k]) * u;
      return r;
    };
    const state = (t) => {
      let s = home;
      for (const m of moves) if (t >= m.at) s = t >= m.at + m.dur ? m.to : mix(m.from, m.to, m.ease((t - m.at) / m.dur));
      return s;
    };
    // Camera position and its right / up / forward vectors, in the subject's own coordinates.
    const frame = (s) => {
      const pitch = Math.max(-89, Math.min(89, s.pitch)) * rad, yaw = s.yaw * rad, sy = ydown ? -1 : 1;
      const T = [s.x, s.y, s.z];
      const C = [T[0] + s.dist * Math.sin(yaw) * Math.cos(pitch), T[1] + sy * s.dist * Math.sin(pitch), T[2] + s.dist * Math.cos(yaw) * Math.cos(pitch)];
      const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
      const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      const f = norm([T[0] - C[0], T[1] - C[1], T[2] - C[2]]), up = [0, sy, 0];
      let r = ydown ? norm(cross(up, f)) : norm(cross(f, up));
      let u = ydown ? cross(f, r) : cross(r, f);
      const cr = Math.cos(s.roll * rad), sr = Math.sin(s.roll * rad);
      [r, u] = [r.map((x, i) => x * cr + u[i] * sr), u.map((x, i) => x * cr - r[i] * sr)];
      return { C, T, r, u, f };
    };
    const toThree = (cam, s, flip) => {
      const { C, r, u, f } = frame(s);
      const y = (v) => (flip ? [v[0], -v[1], v[2]] : v);
      const [c, rr, uu, ff] = [y(C), y(r), y(u), y(f)];
      cam.position.set(c[0], c[1], c[2]);
      const m = new cam.matrix.constructor().makeBasis({ x: rr[0], y: rr[1], z: rr[2] }, { x: uu[0], y: uu[1], z: uu[2] }, { x: -ff[0], y: -ff[1], z: -ff[2] });
      cam.quaternion.setFromRotationMatrix(m);
      if (cam.fov !== s.fov || cam.aspect !== W / H) { cam.fov = s.fov; cam.aspect = W / H; cam.updateProjectionMatrix(); }
      cam.updateMatrixWorld(true);
    };
    const apply = (t) => {
      const s = state(t);
      if (three) toThree(three, s, false);
      if (world) {
        const { C, r, u, f } = frame(s), d = flatDist(s.fov);
        const R = [r, u.map((x) => -x), f.map((x) => -x)];
        const tr = R.map((row, i) => [W / 2, H / 2, d][i] - (row[0] * C[0] + row[1] * C[1] + row[2] * C[2]));
        world.style.transform = `matrix3d(${[R[0][0], R[1][0], R[2][0], 0, R[0][1], R[1][1], R[2][1], 0, R[0][2], R[1][2], R[2][2], 0, tr[0], tr[1], tr[2], 1].map((x) => +x.toFixed(6)).join(',')})`;
        world.parentElement.style.perspective = d.toFixed(3) + 'px';
        for (const a of attached) toThree(a, { ...s }, true);
      }
      return s;
    };
    // A page world is moved by one clock tween over all the moves (rebuilt as moves are added).
    let drive = null;
    const proxy = {};
    Object.defineProperty(proxy, 't', { get: () => 0, set: (v) => apply(v) });
    const cam = {
      set(p) { home = pose(p || {}); plan = { ...home }; apply(0); return cam; },
      to(tl, at, p) {
        const q = p || {}, to = pose(q), dur = q.duration == null ? 1 : Math.max(1e-6, q.duration);
        moves.push({ at: Math.max(0, at), dur, ease: easeOf(q.ease), from: { ...plan }, to });
        moves.sort((a, b) => a.at - b.at);
        plan = to;
        if (world && tl) {
          // the previous drive tween leaves the timeline (and only it: tl.kill() would empty the whole film)
          if (drive) tl.items = tl.items.filter((i) => i.grp !== drive);
          const end = cam.end(), n = tl.items.length;
          tl.fromTo(proxy, { t: 0 }, { t: end, duration: end, ease: 'none', immediateRender: false }, 0);
          drive = tl.items[n].grp;
        }
        return cam;
      },
      // the pose at time t, and the subject (and attached cameras) put there
      pose: (t) => { const s = state(t), { C, T } = frame(s); return { position: C, target: T, distance: s.dist, yaw: s.yaw, pitch: s.pitch, roll: s.roll, fov: s.fov }; },
      apply,
      attach(c) { attached.push(c); apply(0); return cam; },
      end: () => moves.reduce((m, x) => Math.max(m, x.at + x.dur), 0),
      locate,
    };
    apply(0);
    return cam;
  };
})();
