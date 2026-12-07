// Sound effects (FM.sfx, `fm sfx "words"`). A design is fn(o: { dur, pitch, intensity, note, kind }, r, key) -> { sig: mono | [L, R],
// lead (s before the hit) }. Every take is audited and re-rendered with another seed when it fails.
// Designs modelled on earshot (MIT, Leonxlnx/earshot) film effects.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { N, RATE, biquad, db, decay, drive, ensemble, glide, kweight, mix, mtof, noise, osc, partials, peakTo, reverse, rng, shape, sinp, TAU, undb } from './dsp.js';
import { saturate } from './fx.js';
import { FmError } from './project.js';

const P = (o) => o.pitch ?? 1, I = (o) => Math.min(1, Math.max(0, o.intensity ?? 0.5));
const D = (o, d) => Math.min(12, Math.max(0.05, o.dur ?? d * (o.durX ?? 1)));
// Sources whose buffers are long enough for their decays to die out (9 time constants, -78 dB): a tail is never cut.
const fadeEnd = (x) => { const k = Math.min(x.length, N(0.005)); for (let i = 0; i < k; i++) x[x.length - 1 - i] *= i / k; return x; };
const nb = (r, sec, type, f, q, tau) => fadeEnd(decay(biquad(noise(Math.max(sec, 9 * tau), r), type, f, q), tau)); // a noise burst
// a sine falling from f0 to f1 over `sec` (exponential glide), then held while its amplitude decays with tau
const fall = (f0, f1, sec, tau) => { const n = N(Math.max(sec, 9 * tau)), m = N(sec), o = new Float32Array(n), a = N(0.002); let ph = 0; for (let i = 0; i < n; i++) { ph += f0 * Math.pow(f1 / f0, Math.min(1, i / m)) / RATE; o[i] = sinp(ph) * Math.exp(-i / (tau * RATE)) * Math.min(1, i / a); } return fadeEnd(o); };
const bell = (f, tau = 0.45) => partials(f, 7 * tau, [[1, 1, tau], [2.32, 0.35, tau * 0.55], [4.25, 0.15, tau * 0.27], [6.63, 0.06, tau * 0.13]], 0.003);
const mallet = (f, tau = 0.18) => partials(f, 7 * tau, [[1, 1, tau], [3.93, 0.25, tau / 6], [9.2, 0.08, tau / 18]], 0.002);
// an exponential release over the last `sec` (to -60 dB): a held sound ends as a decay, not a cut
const rel = (x, sec) => { const n = x.length, k = Math.min(n, N(sec)); for (let i = 0; i < k; i++) x[n - k + i] *= Math.exp(-6.9 * i / k); return x; };
export const peakAll = (chs, g) => { let m = 0; for (const c of chs) for (const v of c) m = Math.max(m, Math.abs(v)); if (m > 0) for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= g / m; return chs; };
const out = (sig, gain, lead = 0) => ({ sig: Array.isArray(sig) ? peakAll(sig, gain) : peakTo(sig, gain), lead });
const SCALE = [0, 2, 4, 5, 7, 9, 11];
export const C_MAJOR = (d, oct) => { const i = Math.round(d) - 1, o = Math.floor(i / 7); return mtof(60 + SCALE[((i % 7) + 7) % 7] + 12 * (o + oct - 4)); };
export const crush = (x, keep = 4, bits = 5) => { const q = Math.pow(2, bits - 1); let h = 0; for (let i = 0; i < x.length; i++) { if (i % keep === 0) h = Math.round(x[i] * q) / q; x[i] = h; } return x; };

// Whoosh: band noise under a Gaussian-in-dB swell peaking at pk, its centre following the level; gusts, low body.
export function air(r, dur, pk, f0, { q = 0.9, depth = 54, sink = 1.6, body = 0.35, travel = 0.6, gust = 0.3 } = {}) {
  const n = N(dur), lvl = new Float32Array(n), g = biquad(noise(dur, r), 'lp', 14);
  peakTo(g, 1);
  for (let i = 0; i < n; i++) { const u = i / n, x = u < pk ? (pk - u) / pk : (u - pk) / (1 - pk); lvl[i] = undb(-depth * x * x) * (1 + gust * g[i]); }
  const at = (u) => lvl[Math.min(n - 1, Math.floor(u * n))];
  const s = biquad(noise(dur, r), 'bp', (u) => f0 * Math.pow(2, -sink * (1 - Math.pow(Math.min(1, at(u)), 0.6)) - (u > pk ? 0.6 * (u - pk) : 0)), q);
  const b = biquad(biquad(noise(dur, r), 'lp', f0 * 0.35), 'hp', 70);
  peakTo(s, 1); peakTo(b, 1);
  const side = r() < 0.5 ? -1 : 1, L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = (s[i] + body * b[i]) * lvl[i], a = (side * travel * Math.tanh((i / n - pk) / 0.25) + 1) * Math.PI / 4;
    L[i] = v * Math.cos(a); R[i] = v * Math.sin(a);
  }
  return [L, R];
}

// ---------- foley: bodies, materials, machines ----------

// a smooth random curve in -1..1 over time t (s): `hz` smoothstep-interpolated points per second, for slow wander
const drift = (r, sec, hz) => { const p = Array.from({ length: Math.ceil(sec * hz) + 3 }, () => r() * 2 - 1); return (t) => { const x = Math.max(0, t) * hz, i = Math.min(p.length - 2, Math.floor(x)), f = Math.min(1, x - i), s = f * f * (3 - 2 * f); return p[i] + (p[i + 1] - p[i]) * s; }; };
// a struck small metal piece (inharmonic partials)
const clink = (r, f, tau) => partials(f, 7 * tau, [[1, 1, tau], [2.41, 0.6, tau * 0.7], [3.93, 0.4, tau * 0.5], [6.1, 0.25, tau * 0.3]], 0.0008, r);
// one footfall on a surface (p: pitch ratio)
const FOOT = {
  wood: (r, p) => mix([fall(150 * p, 85 * p, 0.04, 0.035)], [nb(r, 0.05, 'bp', 520 * p, 1.4, 0.025), 0.8], [partials(210 * p, 0.4, [[1, 1, 0.05], [2.63, 0.35, 0.025], [4.1, 0.12, 0.012]], 0.001, r), 0.5]),
  gravel: (r, p) => { const g = [[nb(r, 0.04, 'lp', 300 * p, 0.7, 0.03), 0.7]]; for (let k = 0; k < 26; k++) g.push([nb(r, 0.01, 'bp', (1800 + 3500 * r()) * p, 2, 0.002 + 0.004 * r()), (0.3 + 0.7 * r()) * (1 - k / 30), 0.13 * Math.pow(r(), 1.6)]); return mix(...g); },
  metal: (r, p) => mix([fall(170 * p, 90 * p, 0.04, 0.03)], [partials(430 * p, 0.9, [[1, 1, 0.12], [2.76, 0.6, 0.09], [5.4, 0.35, 0.05], [8.93, 0.2, 0.03]], 0.001, r), 0.45], [nb(r, 0.02, 'bp', 3200 * p, 1.2, 0.006), 0.4]),
};
function steps(o, r) {
  const dur = D(o, 2), foot = FOOT[o.kind ?? 'wood'], parts = [];
  for (let t = 0, k = 0; t === 0 || t < dur - 0.3; t += 0.5 + 0.06 * (r() - 0.5), k++) {
    const p = P(o) * (k % 2 ? 0.96 : 1.03), g = (0.55 + 0.45 * I(o)) * (0.85 + 0.15 * r());
    parts.push([foot(r, p), g, t], [foot(r, p * 1.25), g * 0.45, t + 0.05 + 0.02 * r()]); // heel, then toe
  }
  return out(mix(...parts), 0.6);
}
// breath through two formants: an inhale swells to its stop, an exhale falls away; a gust is wind with a whistle
function breath(o, r) {
  const k = o.kind ?? 'exhale', dur = D(o, { gust: 2.2, inhale: 0.9, exhale: 1 }[k]), x = noise(dur, r), w = drift(r, dur, 3);
  if (k === 'gust') {
    const s = biquad(x, 'bp', (u) => (420 + 260 * w(u * dur)) * P(o), 0.9), wh = biquad(noise(dur, r), 'bp', (u) => (950 + 350 * w(u * dur)) * P(o), 9);
    return out(rel(shape(mix([s], [wh, 0.5 + I(o)]), (u, t) => Math.pow(Math.sin(Math.PI * u), 1.5) * (0.7 + 0.3 * w(1.7 * t))), dur * 0.3), 0.4, dur / 2);
  }
  const f = k === 'inhale' ? [1300, 2700] : [650, 1500], y = mix([biquad(x, 'bp', f[0] * P(o), 2.2)], [biquad(x, 'bp', f[1] * P(o), 3), 0.7], [biquad(x, 'hp', 2 * f[1]), k === 'inhale' ? 0.2 : 0.05]);
  return k === 'inhale' ? out(rel(shape(y, (u) => Math.pow(Math.min(1, u / 0.85), 1.6)), dur * 0.15), 0.35, dur * 0.85) : out(rel(shape(y, (u, t) => Math.min(1, t / 0.06) * Math.exp(-2.5 * u)), dur * 0.3), 0.35);
}
// a swarm: insects (buzzing saws wandering in pitch and distance) or a crowd (talkers: voiced syllables through moving formants)
function swarm(o, r) {
  const dur = D(o, o.kind === 'crowd' ? 3 : 2.5), n = N(dur), parts = [];
  if (o.kind !== 'crowd') {
    for (let v = 0; v < 7; v++) {
      const w = drift(r, dur, 0.8), a = drift(r, dur, 0.6), vr = 7 + 6 * r(), f = (190 + 90 * r()) * P(o);
      parts.push([shape(biquad(osc('saw', f, dur, { bend: (t) => 1 + 0.06 * w(t) + 0.012 * Math.sin(TAU * vr * t), phase: r() }), 'bp', 1800 * P(o), 0.8), (u, t) => Math.pow(0.55 + 0.45 * a(t), 2))]);
    }
    parts.push([biquad(noise(dur, r), 'bp', 4200, 1), 0.08]);
  } else {
    for (let v = 0; v < 7; v++) {
      const f = (95 + 130 * r()) * P(o), w = drift(r, dur, 2), g = new Float32Array(n), fc = new Float32Array(n).fill(700);
      for (let t = r() * 0.4; t < dur; t += 0.04 + 0.12 * r()) { // syllables, with breaths between phrases
        const len = 0.09 + 0.2 * r(), i0 = N(t), m = N(len), c = [450, 700, 1100, 1700][Math.floor(r() * 4)] * P(o);
        for (let i = 0; i < m && i0 + i < n; i++) { g[i0 + i] = Math.sin(Math.PI * i / m) ** 2; fc[i0 + i] = c; }
        t += len + (r() < 0.12 ? 0.3 + 0.4 * r() : 0);
      }
      const s = biquad(osc('saw', f, dur, { bend: (t) => 1 + 0.08 * w(t), phase: r() }), 'bp', (u) => fc[Math.floor(u * (n - 1))], 2.5);
      parts.push([shape(s, (u) => g[Math.floor(u * (n - 1))]), 0.6 + 0.4 * r()]);
    }
    parts.push([biquad(noise(dur, r), 'lp', 900), 0.5]);
  }
  return out(rel(shape(biquad(mix(...parts), 'lp', 3500), (u, t) => Math.min(1, t / 0.3)), 0.6), 0.4);
}
// motors: a hum spinning up and down, a servo whirr, a stepper singing its step rate through a resonant chassis
function machine(o, r) {
  const k = o.kind ?? 'hum', dur = D(o, { hum: 2, servo: 0.55, printer: 1.4 }[k]);
  if (k === 'hum') {
    const b = (t) => 0.5 + 0.5 * Math.min(1, t / 0.35, Math.max(0, dur - t) / 0.5), x = mix([osc('saw', 55 * P(o), dur, { bend: b })], [osc('square', 110 * P(o), dur, { bend: b }), 0.3], [osc('sine', 880 * P(o), dur, { bend: b }), 0.1 + 0.15 * I(o)], [biquad(noise(dur, r), 'bp', (u) => 1200 * b(u * dur), 1), 0.15]);
    return out(rel(shape(biquad(x, 'lp', 2500), (u, t) => Math.min(1, t / 0.05) * (2 * b(t) - 1)), dur * 0.25), 0.45);
  }
  if (k === 'servo') {
    const b = (t) => 1 + 1.4 * Math.min(1, t / 0.08, Math.max(0, dur - t) / 0.1), x = mix([osc('saw', 300 * P(o), dur, { bend: b })], [osc('square', 606 * P(o), dur, { bend: b }), 0.3]);
    return out(rel(shape(biquad(x, 'bp', 1500 * P(o), 1.2), (u, t) => Math.min(1, t / 0.01) * (0.75 + 0.25 * Math.sin(TAU * 110 * t))), 0.08), 0.4);
  }
  const n = N(dur), x = new Float32Array(n), rates = [260, 390, 330, 520];
  for (let t = 0; t < dur; ) { // segments at one step rate each, the carriage changing speed between them
    const end = Math.min(dur, t + 0.12 + 0.25 * r()), f = rates[Math.floor(r() * 4)] * P(o);
    for (; t < end; t += 1 / f) x[Math.min(n - 1, N(t))] += 1;
  }
  const y = mix([biquad(x, 'bp', 1800, 6)], [biquad(x, 'bp', 4200, 5), 0.4], [biquad(biquad(x, 'lp', 400), 'lp', 400), 3]);
  return out(rel(shape(y, (u, t) => Math.min(1, t / 0.02)), 0.1), 0.4);
}
// loose small objects: a chain's links, a bunch of keys shaken twice, two dice bouncing then rolling
function rattle(o, r) {
  const k = o.kind ?? 'chain', parts = [];
  if (k === 'chain') { parts.push([nb(r, 0.03, 'bp', 900, 1, 0.02), 0.5]); for (let j = 0; j < 24; j++) parts.push([clink(r, (1700 + 1800 * r()) * P(o), 0.02 + 0.04 * r()), 0.4 + 0.6 * r(), D(o, 0.8) * 0.6 * Math.pow(r(), 1.4)]); }
  else if (k === 'keys') { for (const s of [0, D(o, 0.9) * 0.45]) for (let j = 0; j < 9; j++) parts.push([clink(r, (3200 + 3500 * r()) * P(o), 0.06 + 0.08 * r()), 0.4 + 0.6 * r(), s + 0.18 * Math.pow(r(), 1.5)]); }
  else for (let d = 0; d < 2; d++) {
    let t = 0.03 * r() + d * 0.02, gap = (0.16 + 0.05 * r()) * D(o, 0.9) / 0.9, g = 1;
    const hit = () => mix([partials((1900 + 900 * r()) * P(o), 0.08, [[1, 1, 0.012], [2.3, 0.5, 0.008], [3.7, 0.3, 0.004]], 0.0006, r)], [nb(r, 0.02, 'lp', 600, 0.7, 0.008), 0.5]);
    for (; gap > 0.012; t += gap, gap *= 0.62, g *= 0.8) parts.push([hit(), g, t]);
    for (let j = 0; j < 6; j++, t += 0.025 + 0.02 * r()) parts.push([hit(), g * 0.5 * (1 - j / 7), t]); // the roll
  }
  return out(mix(...parts), 0.5);
}
// liquid into a glass: splash noise, a cavity resonance rising as it fills, a stream of bubble chirps
function pour(o, r) {
  const dur = D(o, 2.2), fill = (u) => 380 * Math.pow(4.5, u) * P(o), x = noise(dur, r), parts = [[biquad(x, 'bp', fill, 6), 0.6], [biquad(x, 'bp', 1100, 0.7), 0.35]];
  for (let t = 0.05; t < dur - 0.2; t += 0.012 + 0.03 * r()) parts.push([decay(osc('sine', fill(t / dur) * (0.8 + 0.5 * r()), 0.06, { bend: (s) => 1 + 25 * s }), 0.01), 0.2 + 0.3 * r(), t]);
  return out(rel(shape(mix(...parts), (u, t) => Math.min(1, t / 0.08)), dur * 0.15), 0.45);
}
// a zipper: tiny teeth clicks at a rate that rises and falls with the pull, over the fabric
function zipper(o, r) {
  const dur = D(o, 0.5), parts = [[shape(biquad(noise(dur, r), 'bp', 2200, 0.6), (u, t) => Math.min(1, t / 0.03)), 0.25]];
  for (let t = 0.005; t < dur - 0.01; t += (0.85 + 0.3 * r()) / ((140 + 320 * Math.sin(Math.PI * t / dur)) * P(o))) parts.push([nb(r, 0.004, 'bp', (3500 + 1500 * r()) * P(o), 1.5, 0.0012), (0.5 + 0.5 * r()) * Math.min(1, (dur - t) / 0.12), t]); // the pull eases off at the end
  return out(rel(mix(...parts), 0.15), 0.45);
}
// a mouse wheel flicked: plastic notches slowing down
function scroll(o, r) {
  const dur = D(o, 0.7), parts = [];
  for (let t = 0, gap = 0.025; t < dur - 0.03; t += gap, gap *= 1.06) parts.push([mix([partials((3600 + 300 * r()) * P(o), 0.03, [[1, 1, 0.003], [1.7, 0.5, 0.002]], 0.0003, r)], [nb(r, 0.008, 'lp', 1200, 0.7, 0.004), 0.6]), (0.6 + 0.2 * r()) * (1 - 0.6 * t / dur), t]);
  return out(mix(...parts), 0.4);
}

// ---------- ZzFX: the 20-number sound format ----------

// Parameter order and defaults of the format (a 21st, filter, is read too). Times in seconds, frequencies in Hz;
// slide in 500 Hz/s, deltaSlide in 500 Hz/s², bitCrush in hundreds of samples at 44.1 kHz.
const ZZ = 'volume randomness frequency attack sustain release shape shapeCurve slide deltaSlide pitchJump pitchJumpTime repeatTime noise modulation bitCrush delay sustainVolume decay tremolo filter'.split(' ');
const ZZ0 = [1, 0.05, 220, 0, 0, 0.1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
// "1,.05,220,,,.1", "[1,.05,220]" or "zzfx(...[1,.05,220])" -> { volume, randomness, ... }; an empty slot keeps the default
export function zzParse(text) {
  const s = String(text), v = (/\[([^\]]*)\]/.exec(s) || /zzfx\s*\(([^)]*)\)/i.exec(s) || [, s])[1].split(',').map((x) => x.trim());
  while (v.length > ZZ.length && v[v.length - 1] === '') v.pop();
  if (v.length > ZZ.length) throw new FmError(`zzfx: ${v.length} numbers, at most ${ZZ.length} (${ZZ.join(', ')})`);
  return Object.fromEntries(ZZ.map((k, i) => {
    const x = v[i] ?? '';
    if (x !== '' && x !== 'undefined' && !Number.isFinite(Number(x))) throw new FmError(`zzfx: "${x}" is not a number (${k})`);
    return [k, x === '' || x === 'undefined' ? ZZ0[i] : Number(x)];
  }));
}
// Render parsed parameters at RATE (mono). Shapes: 0 sine, 1 triangle, 2 saw, 3 clipped tan, 4 noise, 5 square (duty shapeCurve / 2).
// r draws the randomness and the noise, so a seed fixes the take; volume is left to the levelling; filter > 0 high-pass, < 0 low-pass at 2|filter| Hz.
export function zzfx(p, r) {
  const S = RATE, at = Math.max(9, p.attack * S), dc = p.decay * S, su = p.sustain * S, re = p.release * S, dl = Math.floor(p.delay * S);
  const n = Math.max(1, Math.floor(at + dc + su + re + dl)), o = new Float32Array(n), sv = p.sustainVolume;
  const rep = Math.floor(p.repeatTime * S), hold = Math.floor(p.bitCrush * 100 * S / 44100), jt = p.pitchJumpTime * S, mod = TAU * p.modulation / S;
  let f = p.frequency * (1 + p.randomness * (r() * 2 - 1)), f0 = f, sl = p.slide * 500 / S, sl0 = sl, ph = 0, j = 1, s = 0;
  for (let i = 0; i < n; i++) {
    if (hold < 2 || i % hold === 0) {
      const c = ph - Math.floor(ph), sh = p.shape;
      s = sh >= 5 ? (c < p.shapeCurve / 2 ? 1 : -1) : sh >= 4 ? r() * 2 - 1 : sh >= 3 ? Math.max(-1, Math.min(1, Math.tan(TAU * c))) : sh >= 2 ? 1 - 2 * c : sh >= 1 ? 1 - 4 * Math.abs(Math.round(c) - c) : sinp(c);
      if (sh < 5) s = Math.sign(s) * Math.abs(s) ** p.shapeCurve;
      s *= (rep ? 1 - p.tremolo + p.tremolo * Math.sin(TAU * i / rep) : 1) * (i < at ? i / at : i < at + dc ? 1 - ((i - at) / dc) * (1 - sv) : i < at + dc + su ? sv : i < n - dl ? ((n - dl - i) / re) * sv : 0);
    }
    o[i] = dl ? s / 2 + (i < dl ? 0 : (i < n - dl ? 1 : (n - i) / dl) * o[i - dl] / 2) : s;
    const fi = (f += sl += p.deltaSlide * 500 / S / S) * Math.cos(mod * i);
    ph += fi * (1 + (p.noise ? p.noise * (r() * 2 - 1) : 0)) / S;
    if (j && ++j > jt) { f += p.pitchJump; f0 += p.pitchJump; j = 0; }
    if (rep && (i + 1) % rep === 0) { f = f0; sl = sl0; j = j || 1; }
  }
  return p.filter ? biquad(o, p.filter > 0 ? 'hp' : 'lp', 2 * Math.abs(p.filter), 2) : o;
}

export const SFX = {
  // ---- small: interface and arrivals
  pop: { about: 'a small element appears (note: scale degree)', words: 'appear bloop pip', fn: (o, r, key) => out(mix([fall(key(o.note ?? 5, 5) * P(o), key(o.note ?? 5, 4) * P(o), 0.09, 0.035)], [nb(r, 0.006, 'hp', 3000, 0.707, 0.002), 0.3]), 0.5) },
  tick: { about: 'tiny UI tick, a bar or row arriving', words: 'tock ui hover', fn: (o, r) => out(mix([partials(2600 * P(o), 0.07, [[1, 1, 0.008], [2.7, 0.4, 0.004]], 0.0005)], [nb(r, 0.01, 'hp', 5000, 0.707, 0.002), 0.4]), 0.35) },
  click: { about: 'mouse or button click', words: 'button mouse press toggle switch ui', allow: 'gap', fn: (o, r) => out(mix([nb(r, 0.02, 'bp', 3200 * P(o), 1.5, 0.003)], [nb(r, 0.02, 'bp', 2400 * P(o), 1.5, 0.003), 0.6, 0.055]), 0.45) },
  tap: { about: 'a finger tap on glass or a touchscreen', words: 'touch finger knock screen ui', fn: (o, r) => out(mix([partials(1100 * P(o), 0.15, [[1, 1, 0.025], [2.6, 0.5, 0.012], [4.1, 0.25, 0.006]], 0.0006, r)], [nb(r, 0.02, 'lp', 2500, 0.7, 0.003), 0.3 + 0.5 * I(o)]), 0.4) },
  snap: { about: 'a finger snap', words: 'finger-snap fingers', fn: (o, r) => out(mix([nb(r, 0.09, 'bp', 2100 * P(o), 1.6, 0.012)], [nb(r, 0.02, 'hp', 5000, 0.7, 0.002), 0.6]), 0.5) },
  bubble: { about: 'a bubble bloop (intensity > 0.6: a few)', words: 'bloop blub water drip liquid', allow: 'gap', fn: (o, r) => { const parts = []; for (let k = 0, n = I(o) > 0.6 ? 3 : 1; k < n; k++) { const f = (320 + 260 * r()) * P(o); parts.push([decay(osc('sine', f, 0.3, { bend: (t) => 1 + 2.2 * Math.min(1, t / 0.07) }), 0.04, 0.003), 1 - k * 0.2, k * (0.07 + 0.05 * r())]); } return out(mix(...parts), 0.45); } },
  type: { about: 'keyboard typing (dur)', words: 'typing keyboard keys keystroke typewriter', allow: 'gap', fn: (o, r) => { const dur = D(o, 0.8), parts = []; for (let t = 0; t < dur; t += 0.06 + r() * 0.06) parts.push([nb(r, 0.03, 'bp', (1800 + r() * 1800) * P(o), 2, 0.006), 0.5 + r() * 0.5, t]); return out(mix(...parts), 0.3); } },
  shutter: { about: 'camera shutter: a photo, a screenshot', words: 'camera photo screenshot snapshot', allow: 'gap', fn: (o, r) => out(mix([nb(r, 0.03, 'bp', 3500 * P(o), 1.2, 0.005)], [nb(r, 0.01, 'hp', 6000, 0.707, 0.002), 0.5], [nb(r, 0.05, 'bp', 2600 * P(o), 0.9, 0.012), 0.8, 0.07], [partials(3100 * P(o), 0.2, [[1, 1, 0.03], [1.9, 0.5, 0.02]], 0.001), 0.1, 0.07]), 0.5) },
  count: { about: 'a number counting up (dur; dense then slowing, like expo.out)', words: 'counter counting number odometer', allow: 'gap', fn: (o) => { const dur = D(o, 1.2), n = o.ticks ?? 22, parts = []; for (let k = 0; k < n; k++) { const t = (-Math.log2(1 - (k / n) * 0.999) / 10) * dur; parts.push([partials((1900 + 1300 * (k / n)) * P(o), 0.06, [[1, 1, 0.006], [2.4, 0.3, 0.003]], 0.0005), 0.6, t]); } return out(mix(...parts), 0.3); } },
  draw: { about: 'a marker or pen stroke (dur) — underlines, circles', words: 'pen marker pencil scribble write underline', fn: (o, r) => { const dur = D(o, 0.5), s = biquad(noise(dur, r), 'bp', (u) => (2600 + 900 * Math.sin(u * 19)) * P(o), 1.2); const w = rng(9); let g = 0.5; return out(rel(shape(s, (u) => { if ((Math.round(u * 4000) & 63) === 0) g = 0.45 + w() * 0.55; return g * Math.min(1, u / 0.06); }), 0.1), 0.22); } },
  paper: { about: 'paper, a sticky note or photo slapped down', words: 'page flip note card sheet', fn: (o, r) => out(shape(biquad(noise(0.32, r), 'bp', 3000 * P(o), 0.6), (u, t) => Math.exp(-t / 0.045) * (0.6 + 0.4 * Math.sin(t * 380))), 0.45) },
  // ---- air and movement
  whoosh: { about: 'something sweeps past (dur 0.5; peaks on the hit)', words: 'swoosh woosh pass flyby fly air move transition', fn: (o, r) => { const dur = D(o, 0.5); return out(air(r, dur, 0.55, 650 * P(o) * (0.7 + 0.6 * I(o)), { body: 0.8 }), 0.45, dur * 0.55); } },
  swish: { about: 'a thin quick swish: a blade, a flick (0.22 s)', words: 'flick blade thin sword slash', fn: (o, r) => { const dur = D(o, 0.22); return out(air(r, dur, 0.4, 1900 * P(o), { q: 1.4, sink: 1, body: 0.2 }), 0.4, dur * 0.4); } },
  whip: { about: 'fast camera whip / slide-out', words: 'whip-pan pan fast', fn: (o, r) => { const dur = D(o, 0.26); return out(air(r, dur, 0.6, 2400 * P(o), { q: 1.1, depth: 48, body: 0.2 }), 0.5, dur * 0.6); } },
  swipe: { about: 'a soft UI swipe: a card or a screen pushed aside', words: 'swipe-left drag card screen gesture ui', fn: (o, r) => { const dur = D(o, 0.18); return out(air(r, dur, 0.5, 1800 * P(o), { q: 1.2, body: 0.1, travel: 0.3 }), 0.32, dur * 0.5); } },
  slide: { about: 'slide whistle falling (dur)', words: 'slide-whistle cartoon fall', fn: (o) => out(glide(1500 * P(o), 320 * P(o), D(o, 0.35), 99, 0.01), 0.35) },
  sweep: { about: 'a resonant filter sweep up and back down: a transition (dur 1.2; peaks on the hit)', words: 'filter transition sweeper', fn: (o, r) => { const dur = D(o, 1.2), x = mix([osc('saw', 55 * P(o), dur)], [noise(dur, r), 0.5]); return out(rel(shape(biquad(x, 'lp', (u) => 180 * P(o) * Math.pow(2, (4.5 + I(o)) * Math.sin(Math.PI * u)), 5), (u) => (u < 0.5 ? Math.pow(Math.sin(Math.PI * u), 1.5) : 1)), dur / 2), 0.4, dur / 2); } },
  // ---- builds and falls
  riser: { about: 'a swell that ends on the hit (dur)', words: 'rise build buildup swell uplifter tension', allow: 'cut', fn: (o, r) => { const dur = D(o, 0.8), s = biquad(noise(dur, r), 'bp', (u) => (500 + 5000 * u * u) * P(o), 0.8), t = glide(180 * P(o), 720 * P(o), dur, 99); return out(shape(mix([s], [t, 0.15]), (u) => Math.pow(u, 2.2) * (u > 0.97 ? (1 - u) / 0.03 : 1)), 0.4, dur); } },
  reverse: { about: 'a reversed cymbal swelling into the hit (dur; ends on `at`)', words: 'reverse-cymbal reversed suck backwards', allow: 'cut', fn: (o, r) => { const dur = D(o, 1.2), x = reverse(mix([decay(biquad(noise(dur, r), 'hp', 2500 * P(o)), dur * 0.3)], [decay(biquad(noise(dur, r), 'bp', 7000 * P(o), 0.7), dur * 0.2), 0.6])); return out(x, 0.4, dur); } },
  downlifter: { about: 'a falling noise sweep after a hit or into a quiet scene (dur 1.4)', words: 'downer fall falling drop-off down', fn: (o, r) => { const dur = D(o, 1.4), s = biquad(noise(dur, r), 'bp', (u) => 1500 * P(o) * Math.pow(2, -3 * u), 0.8), t = glide(500 * P(o), 60 * P(o), dur, 99); return out(rel(shape(mix([s], [t, 0.25]), (u, tt) => Math.min(1, tt / 0.02) * (1 - 0.6 * u)), dur * 0.4), 0.4); } },
  powerdown: { about: 'a tape stop / power down: everything slows to nothing (dur 0.9)', words: 'tape-stop shutdown power-down slowdown turn-off', fn: (o) => { const dur = D(o, 0.9), b = (t) => Math.max(30 / (220 * P(o)), Math.pow(Math.max(0, 1 - t / dur), 2)); const x = mix([osc('saw', 220 * P(o), dur, { bend: b })], [osc('saw', 330 * P(o), dur, { bend: b }), 0.6]); return out(rel(biquad(x, 'lp', (u) => 1800 * P(o) * b(u * dur), 0.8), dur * 0.45), 0.4); } },
  subdrop: { about: 'an 808 sub falling away under a drop or a big reveal (dur)', words: 'sub-drop sub 808 bass-drop', fn: (o) => { const dur = D(o, 1.4); return out(drive(fall(110 * P(o), 30 * P(o), dur * 0.6, dur * 0.15), 1.3), 0.8); } },
  // ---- hits
  hit: { about: 'a short punch for a hard cut on the beat (kick + click; tech montages)', words: 'cut beat kick', fn: (o, r) => out(mix([fall(160 * P(o), 48 * P(o), 0.2, 0.06)], [nb(r, 0.03, 'hp', 3500, 0.707, 0.006), 0.4 + 0.6 * I(o)], [nb(r, 0.08, 'bp', 1800, 1, 0.02), 0.35]), 0.7) },
  punch: { about: 'a body punch: a fight hit, a bold word punched in', words: 'fist fight smack strike', fn: (o, r) => out(saturate(mix([fall(180 * P(o), 70 * P(o), 0.25, 0.05)], [nb(r, 0.06, 'bp', 1200 * P(o), 1, 0.02), 1.4], [nb(r, 0.02, 'hp', 3000, 0.707, 0.006), 0.3]), { drive: 0.3 + 0.5 * I(o) }), 0.7) },
  thud: { about: 'a card or object lands on the desk', words: 'thump land landing drop settle', fn: (o, r) => out(mix([fall(120 * P(o), 52 * P(o), 0.22, 0.09)], [nb(r, 0.08, 'lp', 900, 0.707, 0.025), 0.6], [nb(r, 0.03, 'bp', 2500, 1, 0.008), 0.18]), 0.6) },
  stamp: { about: 'a rubber stamp thumps down', words: 'approved seal rubber-stamp', fn: (o, r) => out(mix([fall(140 * P(o), 60 * P(o), 0.25, 0.07)], [nb(r, 0.06, 'bp', 1400, 0.8, 0.02), 0.9], [nb(r, 0.02, 'hp', 4000, 0.707, 0.006), 0.3]), 0.7) },
  impact: { about: 'a title slams in (big, use once or twice)', words: 'slam crash title smash', fn: (o, r) => out(biquad(mix([fall(95 * P(o), 45 * P(o), 0.9, 0.22)], [nb(r, 0.5, 'lp', 1600 + 1600 * I(o), 0.707, 0.12), 1.4], [nb(r, 0.05, 'hp', 3000, 0.707, 0.02), 0.35]), 'hp', 40), 0.8) },
  boom: { about: 'a deep cinematic boom with a long tail (dur 2.8): a logo, the end card', words: 'explosion thunder rumble cinematic trailer logo', fn: (o, r) => { const dur = D(o, 2.8), sub = fall(62 * P(o), 30 * P(o), dur * 0.5, dur / 7), side = () => mix([sub], [peakTo(nb(r, 0.1, 'lp', 500, 0.707, dur / 8), 1), 1.6], [peakTo(nb(r, 0.1, 'bp', 1200, 0.8, 0.08), 1), 0.6 + 0.4 * I(o)]); return out([side(), side()], 0.8); } },
  braam: { about: 'a huge brassy trailer braam (dur 2.2)', words: 'brass horn trailer inception epic', fn: (o, r, key) => { const dur = D(o, 2.2), cut = (u) => 200 + (1200 + 1800 * I(o)) * Math.exp(-u * 2.5); const x = mix([ensemble(key(1, 2) * P(o), dur, { voices: 6, spread: 0.012, cutoff: cut, att: 0.02, rel: 0.01 }, r)], [ensemble(key(1, 1) * P(o), dur, { voices: 4, spread: 0.008, cutoff: cut, att: 0.02, rel: 0.01 }, r), 0.8]); return out(rel(drive(x, 2), dur * 0.6), 0.75); } },
  heartbeat: { about: 'a heartbeat, lub-dub at 70 bpm (dur)', words: 'heart pulse heartbeats', allow: 'gap', fn: (o) => { const dur = D(o, 1.8), parts = []; for (let t = 0; t === 0 || t < dur - 0.4; t += 60 / 70) parts.push([fall(65 * P(o), 40, 0.1, 0.05), 1, t], [fall(55 * P(o), 38, 0.1, 0.045), 0.7, t + 0.2]); return out(drive(mix(...parts), 1.5), 0.7); } },
  // ---- tones
  ding: { about: 'a bell: something is right / done (note: scale degree)', words: 'bell ring correct', fn: (o, r, key) => out(bell(key(o.note ?? 1, 6) * P(o), 0.35), 0.4) },
  chime: { about: 'two rising bell notes: a reveal, the end card', words: 'reveal chimes jingle', fn: (o, r, key) => out(mix([bell(key(1, 5) * P(o), 0.4)], [bell(key(5, 5) * P(o), 0.45), 0.9, 0.11]), 0.45) },
  notify: { about: 'a notification: two soft mallet notes', words: 'notification message alert ping incoming toast', fn: (o, r, key) => out(mix([mallet(key(5, 5) * P(o), 0.1)], [mallet(key(1, 6) * P(o), 0.12), 0.9, 0.12]), 0.4) },
  success: { about: 'success: a quick rising arpeggio (done, paid, level up)', words: 'done complete win level-up achievement correct confirm paid', fn: (o, r, key) => out(mix(...[1, 3, 5, 8].map((d, i) => [mallet(key(d, 5) * P(o), i === 3 ? 0.14 : 0.08), 1 - i * 0.08, i * 0.075])), 0.42) },
  error: { about: 'error: two low buzzy notes falling (wrong, denied)', words: 'wrong fail failure denied invalid buzz buzzer warning', allow: 'gap', fn: (o, r, key) => { const n = (f) => rel(shape(biquad(osc('square', f, 0.24), 'lp', 1400), (u, t) => Math.min(1, t / 0.004)), 0.16); return out(mix([n(key(3, 3) * P(o))], [n(key(1, 3) * P(o)), 1, 0.15]), 0.4); } },
  coin: { about: 'a coin pickup (two square notes, 8-bit)', words: 'pickup collect reward money point 8-bit retro game', fn: (o) => { const a = osc('square', 988 * P(o), 0.08), b = decay(osc('square', 1319 * P(o), 0.85), 0.12, 0.0005); return out(biquad(mix([shape(a, (u, t) => Math.min(1, t / 0.0005))], [b, 1, 0.08]), 'lp', 7000), 0.35); } },
  laser: { about: 'a laser shot: pew', words: 'pew zap blaster shoot shot sci-fi', fn: (o) => { const dur = D(o, 0.3); return out(decay(biquad(osc('saw', 1, dur * 2.3, { bend: (t) => (2600 * Math.exp(-t / (0.07 * dur / 0.3)) + 180) * P(o) * (1 + 0.04 * Math.sin(t * 380)) }), 'lp', (u) => 800 + 5200 * Math.exp(-3 * u)), dur * 0.25, 0.002), 0.4); } },
  sparkle: { about: 'glitter: a highlight, a star', words: 'glitter twinkle star shine glint', fn: (o, r, key) => { const parts = []; for (let k = 0; k < 7; k++) parts.push([bell(key([1, 3, 5, 6, 8][Math.floor(r() * 5)], 7 + (r() < 0.3 ? 1 : 0)) * P(o), 0.1), 0.5 - k * 0.05, k * 0.045 + r() * 0.02]); return out(mix(...parts), 0.3); } },
  shimmer: { about: 'a high shimmering swell (dur 1.6): light, a reveal, wonder', words: 'shimmering glow ethereal dreamy wonder', fn: (o, r, key) => { const dur = D(o, 1.6), L = new Float32Array(N(dur)), R = new Float32Array(N(dur)); [1, 2, 3, 5, 6, 8].forEach((d, k) => { const f = key(d, 6) * P(o), tr = 6 + 5 * r(), ph = r(), c = k % 2 ? R : L; for (let i = 0; i < c.length; i++) { const t = i / RATE; c[i] += sinp(f * t + ph) * (0.6 + 0.4 * Math.sin(2 * Math.PI * tr * t)); } }); const h = biquad(noise(dur, r), 'hp', 7000); for (let i = 0; i < L.length; i++) { const u = i / L.length, e = u < 0.5 ? Math.pow(Math.sin(Math.PI * u), 1.2) : Math.exp(-6.9 * Math.pow((u - 0.5) * 2, 1)); L[i] = (L[i] + 0.3 * h[i]) * e; R[i] = (R[i] + 0.3 * h[i]) * e; } return out([L, R], 0.3, dur / 2); } },
  magic: { about: 'a magic wand: a rising sparkle run with shimmer', words: 'wand spell fairy enchant magical', fn: (o, r, key) => { const parts = [[nb(r, 0.1, 'hp', 6000, 0.707, 0.2), 0.12]]; [1, 2, 3, 5, 6, 8, 9, 10, 12, 13].forEach((d, k) => parts.push([bell(key(d, 5) * P(o), 0.15), 0.5 + 0.03 * k, k * 0.04 + r() * 0.01])); return out(mix(...parts), 0.35); } },
  boing: { about: 'a spring: a jump, a playful reaction', words: 'spring bounce jump cartoon', fn: (o) => { const n = N(1.3), s = new Float32Array(n); let ph = 0; for (let i = 0; i < n; i++) { const t = i / RATE; ph += (220 + 300 * (t / 0.5) + 60 * Math.sin(t * 70) * Math.exp(-t / 0.2)) * P(o) / RATE; s[i] = sinp(ph) * Math.exp(-t / 0.18); } return out(s, 0.4); } },
  // ---- digital
  glitch: { about: 'a digital stutter burst: a glitch cut, data corrupting, a screen switching', words: 'stutter digital corrupt error-glitch bitcrush', allow: 'clicks clip gap cut', fn: (o, r) => { const dur = D(o, 0.3), parts = []; for (let t = 0; t < dur; t += 0.018 + r() * 0.03) { const g = r() < 0.5 ? osc('square', (300 + r() * 2400) * P(o), 0.012 + r() * 0.02) : biquad(noise(0.015 + r() * 0.02, r), 'bp', 1000 + r() * 6000, 2); parts.push([decay(g, 0.02), 0.4 + r() * 0.6, t]); } return out(crush(mix(...parts), 3, 6), 0.4); } },
  static: { about: 'TV / radio static crackle (dur 1.0)', words: 'noise crackle radio tv interference white-noise hiss', fn: (o, r) => { const dur = D(o, 1), x = biquad(noise(dur, r), 'hp', 900 * P(o)); let g = 1, next = 0; return out(rel(shape(x, (u, t) => { if (t >= next) { g = 0.3 + 0.7 * r(); next = t + 0.02 + 0.04 * r(); } return g * (r() < 0.002 ? 3 : 1) * Math.min(1, t / 0.01); }), 0.08), 0.3); } },
  // ---- foley: bodies, materials, machines (kind: the first is the default)
  step: { about: 'footsteps, about two a second (dur 2)', kinds: 'wood gravel metal', words: 'footstep walk walking stomp stride boots heel', allow: 'gap', fn: steps },
  breath: { about: 'a breath, or a gust of wind (dur)', kinds: 'exhale inhale gust', words: 'breathe breathing sigh blow gasp wind breeze', fn: breath },
  swarm: { about: 'a swarm of insects or a murmuring crowd (dur 2.5-3)', kinds: 'insects crowd', words: 'bee insect buzzing mosquito hive murmur audience chatter people', fn: swarm },
  machine: { about: 'a motor hum, a robot servo or a printer stepper (dur)', kinds: 'hum servo printer', words: 'motor engine robot robotic stepper mechanical whir whirr fan', fn: machine },
  rattle: { about: 'loose small objects: chain links, a bunch of keys, two dice', kinds: 'chain keys dice', words: 'clatter clank rattling jingling keyring shake', allow: 'gap', fn: rattle },
  pour: { about: 'liquid poured into a glass, the pitch rising as it fills (dur 2.2)', words: 'pouring poured water drink coffee juice fill-glass', fn: pour },
  zipper: { about: 'a zipper pulled (dur 0.5)', words: 'zip unzip zipping jacket', fn: zipper },
  scroll: { about: 'a mouse wheel flicked: notches slowing down (dur 0.7)', words: 'wheel scrolling mouse-wheel scroll-wheel ratchet notch', allow: 'gap', fn: scroll },
  // ---- any ZzFX sound
  zzfx: { about: 'a sound from ZzFX\'s 20 numbers (zz: "1,.05,220,…"; fm sfx --zz)', words: 'zz', allow: 'cut clip', fn: (o, r) => { const p = zzParse(o.zz ?? ''); return out(zzfx(p, r), 0.5, Math.max(9 / RATE, p.attack)); } },
};

// ---------- the take: audit, retries, finish ----------

const chans = (sig) => (Array.isArray(sig) ? sig : [sig]);
const peakOf = (sig) => { let m = 0; for (const c of chans(sig)) for (const v of c) m = Math.max(m, Math.abs(v)); return m; };

// clicks: a 1 ms frame whose second difference stands 18 dB over its neighbours, away from the loudest moment
function clicks(x) {
  const F = 48, k = Math.floor((x.length - 2) / F);
  if (k < 24) return 0;
  const e = new Float64Array(k), lv = new Float64Array(k), top = new Float64Array(k);
  for (let f = 0; f < k; f++) {
    let s = 0, m1 = 0, m2 = 0, a = 0;
    for (let i = f * F + 1; i <= f * F + F; i++) { const d = x[i + 1] - 2 * x[i] + x[i - 1], q = d * d; s += q; if (q > m1) { m2 = m1; m1 = q; } else if (q > m2) m2 = q; a = Math.max(a, Math.abs(x[i])); }
    e[f] = s; top[f] = (m1 + m2) / (s + 1e-30); lv[f] = a;
  }
  let ip = 0; for (let f = 1; f < k; f++) if (lv[f] > lv[ip]) ip = f;
  const med = (a, b) => { const v = Array.from(e.subarray(Math.max(0, a), Math.min(k, b))).sort((p, q) => p - q); return v.length ? v[v.length >> 1] : 0; };
  let n = 0;
  for (let f = 0; f < k; f++) {
    if (Math.abs(f - ip) <= 3 || lv[f] < lv[ip] * 3e-4 || top[f] < 0.6) continue;
    const pre = med(f - 10, f - 2), post = med(f + 3, f + 11);
    let around = 0; for (let j = Math.max(0, f - 10); j < Math.min(k, f + 11); j++) if (Math.abs(j - f) > 2) around = Math.max(around, e[j]); // a waveform's own edges recur
    if (e[f] > 63 * Math.max(around, 1e-20) && Math.max(pre, post) < 6.3 * Math.max(Math.min(pre, post), 1e-20)) { n++; f += 2; }
  }
  return n;
}

// still decaying when the file stops (5 ms frames, re its loudest): the tail was cut
function cutTail(x) {
  const F = 240, k = Math.floor(x.length / F);
  if (k < 12) return null;
  const e = []; for (let f = 0; f < k; f++) { let s = 0; for (let i = f * F; i < f * F + F; i++) s += x[i] * x[i]; e.push(10 * Math.log10(s / F + 1e-20)); }
  let ip = 0; for (let f = 1; f < k; f++) if (e[f] > e[ip]) ip = f;
  const rel = e.map((v) => v - e[ip]), end = (rel[k - 1] + rel[k - 2]) / 2;
  if (k - ip < 12 || end < -55) return null;
  let st = Math.max(ip, k - 38); for (let f = st + 1; f < k - 8; f++) if (rel[f] - rel[f - 1] > 10) st = f; // the last event's decay
  const before = rel.slice(st, k - 8), m = before.length;
  let slope = 0;
  if (m >= 4) { const mx = (m - 1) / 2, my = before.reduce((a, b) => a + b, 0) / m; let num = 0, den = 0; before.forEach((v, i) => { num += (i - mx) * (v - my); den += (i - mx) ** 2; }); slope = num / den / 0.005; }
  const from = (rel[k - 10] + rel[k - 9] + rel[k - 8]) / 3, expect = Math.max(3, -slope * 0.04);
  if (from - end > 3 * expect + 6 && from > -50) return from;
  if (slope < -20 && end > -50) return end;
  return null;
}

// The model-free audit of a take: [{ code, msg }], [] = clean. `allow`: codes the design means (a riser stops on its hit).
export function audit(sig, allow = '') {
  const cs = chans(sig), w = [], add = (code, msg) => { if (!allow.split(' ').includes(code)) w.push({ code, msg }); };
  for (const c of cs) for (const v of c) if (!Number.isFinite(v)) return [{ code: 'nan', msg: 'non-finite samples' }];
  const pk = peakOf(sig);
  if (pk < 1e-4) return [{ code: 'silent', msg: 'silent' }];
  const m = new Float32Array(cs[0].length); for (const c of cs) for (let i = 0; i < c.length; i++) m[i] += c[i] / cs.length;
  let overs = 0, flat = 0;
  for (const c of cs) { let run = 0; for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > 1) overs++; if (i && v >= 0.99 * pk && Math.abs(c[i] - c[i - 1]) < 2e-6) { if (++run === 2) flat++; } else run = 0; } }
  if (overs || flat) add('clip', `clipped: ${flat} flat tops, ${overs} samples over full scale`);
  let mean = 0; for (const v of m) mean += v; mean /= m.length;
  if (Math.abs(mean) > 0.01 * pk) add('dc', `DC offset ${db(Math.abs(mean) / pk).toFixed(0)} dB re peak`);
  const edge = Math.max(...cs.map((c) => Math.max(Math.abs(c[0]), Math.abs(c[c.length - 1]))));
  if (edge > 0.01 * pk) add('edge', `starts or ends off zero (${db(edge / pk).toFixed(0)} dB re peak)`);
  const k = clicks(m);
  if (k) add('clicks', `${k} click${k > 1 ? 's' : ''} inside`);
  const cut = cutTail(m);
  if (cut != null) add('cut', `tail cut at ${cut.toFixed(0)} dB re peak`);
  let first = -1, last = -1, run = 0, gap = 0;
  for (let i = 0; i < m.length; i++) if (Math.abs(m[i]) > pk * 1e-3) { if (first < 0) first = i; last = i; }
  for (let i = first; i < last; i++) { if (Math.abs(m[i]) < 1e-6) { if (++run === 96) gap++; } else run = 0; }
  if (gap) add('gap', 'digital silence inside');
  return w;
}

// as it ships: 20 Hz high-pass, 0.5 ms fade-in, silent tail (-66 dB re peak) cut with 12 ms kept and faded out
export function finish(sig) {
  const cs = chans(sig).map((c) => biquad(c, 'hp', 20)), pk = peakOf(sig), fl = pk * undb(-66);
  let last = 0; for (const c of cs) for (let i = c.length - 1; i > last; i--) if (Math.abs(c[i]) > fl) { last = i; break; }
  const n = Math.min(cs[0].length, last + N(0.012)), a = N(0.0005), f = Math.min(n, N(0.008));
  const done = cs.map((c) => { const y = c.slice(0, n); for (let i = 0; i < Math.min(a, n); i++) y[i] *= 0.5 - 0.5 * Math.cos(Math.PI * i / a); for (let i = 0; i < f; i++) y[n - 1 - i] *= Math.sin(Math.PI / 2 * i / f) ** 2; return y; });
  const p2 = peakOf(done);
  if (p2 > 0) for (const c of done) for (let i = 0; i < c.length; i++) c[i] *= pk / p2;
  return Array.isArray(sig) ? done : done[0];
}

export const TRIES = 4; // the first take and up to three new seeds
// One clean take: { sig, lead, seed, warnings, tries, kind } — first to pass the audit, else fewest warnings; a retry adds 101 (or ':k').
export function take(name, o = {}, seed = 0, key = C_MAJOR) {
  const d = SFX[name], kinds = d?.kinds?.split(' ');
  if (!d) throw new FmError(`unknown sound effect: ${name}`);
  if (kinds && o.kind != null && !kinds.includes(o.kind)) throw new FmError(`${name} has no kind "${o.kind}": ${kinds.join(', ')}`);
  let best = null;
  for (let k = 0; k < TRIES; k++) {
    const s = k === 0 ? seed : typeof seed === 'number' ? seed + 101 * k : `${seed}:${k}`;
    const { sig, lead } = d.fn(o, rng(s), key), fin = finish(sig), warnings = audit(fin, d.allow);
    if (!best || warnings.length < best.warnings.length) best = { sig: fin, lead, seed: s, warnings, tries: k + 1, kind: kinds && (o.kind ?? kinds[0]) };
    if (!warnings.length) break;
  }
  return best;
}

// ---------- level: true peak and momentary-max loudness ----------

const TAPS = [1, 2, 3].map((p) => Array.from({ length: 16 }, (_, j) => { const x = j - 7 - p / 4; return (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * x / 8.5)); }));
// 4x-oversampled peak (dBTP), so a file does not clip once encoded
export function truePeak(sig) {
  let m = 0;
  for (const c of chans(sig)) for (let i = 0; i < c.length; i++) {
    m = Math.max(m, Math.abs(c[i]));
    for (const h of TAPS) { let s = 0; for (let j = 0; j < 16; j++) { const v = c[i + j - 7]; if (v !== undefined) s += v * h[j]; } m = Math.max(m, Math.abs(s)); }
  }
  return db(m);
}
// the loudest 400 ms, K-weighted (a sound shorter than that is measured in a 400 ms window): LUFS-M max
export function lufsMax(sig) {
  const ks = chans(sig).map(kweight), n = ks[0].length, w = N(0.4), sq = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { let s = 0; for (const c of ks) s += c[i] * c[i]; sq[i + 1] = sq[i] + s; }
  let z = 0;
  for (let s = 0; ; s += N(0.01)) { z = Math.max(z, (sq[Math.min(n, s + w)] - sq[s]) / w); if (s + w >= n) break; }
  return -0.691 + 10 * Math.log10(Math.max(z, 1e-12));
}
const CEIL = -1, CAP = -14; // dBTP; LUFS-M max: a dense sound at full peak is far louder than a tap at full peak

// ---------- words -> design ----------

const STOP = new Set('a an the of for to in on with and or my our your some sound sounds effect effects sfx fx please like that this it is be app one into onto from at by'.split(' '));
const MODS = {
  soft: { intensity: 0.25 }, gentle: { intensity: 0.25 }, subtle: { intensity: 0.25 }, quiet: { intensity: 0.25 }, light: { intensity: 0.25 }, small: { intensity: 0.3 }, tiny: { intensity: 0.2 },
  big: { intensity: 0.9, pitch: 0.85 }, huge: { intensity: 1, pitch: 0.8 }, heavy: { intensity: 0.9, pitch: 0.85 }, massive: { intensity: 1, pitch: 0.75 }, hard: { intensity: 0.9 }, strong: { intensity: 0.85 }, loud: { intensity: 0.85 }, epic: { intensity: 1, pitch: 0.85 },
  low: { pitch: 0.8 }, deep: { pitch: 0.75 }, dark: { pitch: 0.8 }, high: { pitch: 1.25 }, bright: { pitch: 1.25 }, sharp: { pitch: 1.2 }, thin: { pitch: 1.3 },
  long: { durX: 1.6 }, slow: { durX: 1.5 }, short: { durX: 0.6 }, quick: { durX: 0.6 }, fast: { durX: 0.6 }, snappy: { durX: 0.5 },
};
const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const VOCAB = Object.entries(SFX).map(([name, d]) => ({ name, terms: new Map([...(d.kinds?.split(' ') ?? []).map((t) => [stem(t), 1]), ...d.words.split(' ').map((t) => [stem(t), 3]), [name, 6]]) })); // a kind word only tips the balance

// best design for plain words: { pick, also, mods, unknown } (pick null when nothing fits: `closest` instead)
export function match(words) {
  let text = String(words).toLowerCase().replace(/[^a-z0-9.\- ]+/g, ' ');
  const mods = {}, durM = text.match(/(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b/);
  if (durM) { mods.dur = Number(durM[1]) / (durM[2].startsWith('m') ? 1000 : 1); text = text.replace(durM[0], ' '); }
  const toks = text.split(/[\s]+/).filter(Boolean);
  const cut = toks.findIndex((t, i) => i > 0 && /^(when|as|each|while|after|before|every|once|into)$/.test(t)); // the moment, not the sound
  const ws = (cut > 0 ? toks.slice(0, cut) : toks).map((t) => t.replace(/^[-.]+|[-.]+$/g, '')).filter((t) => t && !/^\d/.test(t));
  const terms = [...ws.map(stem), ...ws.slice(1).map((t, i) => `${ws[i]}-${stem(t)}`), ...ws.slice(1).map((t, i) => stem(ws[i] + t))];
  const used = new Set(), unknown = [];
  for (const w of ws) if (MODS[w]) { Object.assign(mods, MODS[w]); used.add(w); }
  const scored = VOCAB.map((v) => {
    let s = 0;
    for (const t of terms) { const g = v.terms.get(t) || v.terms.get(t.replace(/-/g, '')) || 0; if (g) { s += g; for (const p of t.split('-')) used.add(p); } }
    return { name: v.name, s };
  }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s);
  for (const w of ws) if (!used.has(w) && !used.has(stem(w)) && !STOP.has(w)) unknown.push(w);
  const kind = scored.length && SFX[scored[0].name].kinds?.split(' ').find((k) => ws.some((w) => stem(w) === stem(k)));
  if (kind) mods.kind = kind;
  if (!scored.length) {
    const grams = (s) => new Set(Array.from({ length: Math.max(1, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
    const sim = (a, b) => { const A = grams(a), B = grams(b); let n = 0; for (const g of A) if (B.has(g)) n++; return (2 * n) / (A.size + B.size); };
    const near = VOCAB.map((v) => ({ name: v.name, s: Math.max(0, ...unknown.flatMap((u) => [...v.terms.keys()].map((t) => sim(u, t)))) })).sort((a, b) => b.s - a.s);
    return { pick: null, closest: near.slice(0, 3).map((x) => x.name), mods, unknown };
  }
  return { pick: scored[0].name, also: scored.slice(1, 4).map((x) => x.name), mods, unknown };
}

// ---------- fm sfx ----------

const f2 = (x) => x.toFixed(2);
export const LIST_SFX = () => Object.entries(SFX).map(([k, v]) => `  ${k.padEnd(11)} ${v.about}${v.kinds ? ` (kind: ${v.kinds.replace(/ /g, ' | ')})` : ''}`).join('\n');

// fm sfx "<words>" [-o file] [--seed n] [--dur s] [--pitch semitones] [--kind k] [--n takes] [--bits 16|24] [--sound name] | --zz "<numbers>" | --list
export async function sfxCommand(words, flags = {}) {
  if (flags.list) return `${Object.keys(SFX).length} designs (fm sfx "<words>" -o file.wav; in a film FM.sfx('<name>', at, { dur, pitch, gain, pan })):\n${LIST_SFX()}`;
  if (!words && !flags.sound && !flags.zz) throw new FmError('usage: fm sfx "<plain words>" [-o file.wav] [--seed n] [--dur s] [--pitch semitones] [--kind k] [--n takes] [--bits 16|24]  ·  fm sfx --zz "<ZzFX numbers>"  ·  fm sfx --list');
  if (flags.zz === true) throw new FmError('--zz needs the numbers: fm sfx --zz "1,.05,220,0,0,.1"');
  const m = flags.zz ? { pick: 'zzfx', also: [], mods: {}, unknown: [] } : flags.sound ? { pick: String(flags.sound), also: [], mods: {}, unknown: [] } : match(words);
  if (!m.pick) return `no design for "${words}"; closest: ${m.closest.join(', ')} (fm sfx --list)`;
  if (!SFX[m.pick]) throw new FmError(`unknown design "${m.pick}" — fm sfx --list`);
  const { toWav } = await import('./sound.js');
  const o = { intensity: m.mods.intensity, pitch: (m.mods.pitch ?? 1) * (flags.pitch != null ? Math.pow(2, Number(flags.pitch) / 12) : 1) };
  if (flags.dur != null || m.mods.dur != null) o.dur = Number(flags.dur ?? m.mods.dur);
  else if (m.mods.durX) o.durX = m.mods.durX;
  if (flags.kind ?? m.mods.kind) o.kind = String(flags.kind ?? m.mods.kind);
  if (flags.zz) o.zz = String(flags.zz);
  const n = Math.max(1, Number(flags.n) || 1), seed0 = Number(flags.seed) || 0, bits = Number(flags.bits) === 16 ? 16 : 24;
  const base = resolve(flags.o || flags.out || `sfx-${m.pick}.wav`), lines = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now(), t = take(m.pick, o, seed0 + i), ms = Math.round(performance.now() - t0);
    const L = chans(t.sig)[0], R = chans(t.sig)[1] || L;
    const tp = truePeak([L, R]), lu = lufsMax([L, R]), g = Math.min(CEIL - tp, CAP - lu);
    const T = { n: L.length, L: L.map((v) => v * undb(g)), R: R.map((v) => v * undb(g)) };
    const file = n > 1 ? base.replace(/(\.wav)?$/i, `-${i + 1}.wav`) : base;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, toWav(T, bits));
    lines.push(`${file}: ${m.pick}${t.kind ? ` ${t.kind}` : ''} (${f2(T.n / RATE)} s, hit at ${f2(t.lead)} s, peak ${(tp + g).toFixed(1)} dBTP, ${(lu + g).toFixed(1)} LUFS-M, ${t.warnings.length ? `not clean: ${t.warnings.map((w) => w.msg).join('; ')}` : 'clean'}, seed ${t.seed}${t.tries > 1 ? `, ${t.tries} tries` : ''}, rendered in ${ms} ms)`);
  }
  const src = String(SFX[m.pick].fn), uses = { intensity: 'I(o)', pitch: 'P(o)', dur: 'D(o', durX: 'D(o' }; // what the design reads
  const set = Object.entries(o).filter(([k, v]) => v != null && !(k === 'pitch' && v === 1) && k !== 'zz' && !(k === 'kind' && SFX[m.pick].kinds)), said = ([k, v]) => `${k === 'durX' ? 'dur ×' : `${k} `}${typeof v === 'number' ? +v.toFixed(2) : v}`;
  if (set.some(([k]) => src.includes(uses[k]))) lines.push(`  played with: ${set.filter(([k]) => src.includes(uses[k])).map(said).join(', ')}`);
  if (set.some(([k]) => !src.includes(uses[k]))) lines.push(`  ignored by ${m.pick}: ${set.filter(([k]) => !src.includes(uses[k])).map(said).join(', ')}`);
  if (m.unknown.length) lines.push(`  not understood: ${m.unknown.join(', ')}`);
  if (m.also.length) lines.push(`  also: ${m.also.join(', ')} (--sound <name>)`);
  return lines.join('\n');
}
