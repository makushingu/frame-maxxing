// Mix effects for the score (reverb, delay, chorus, EQ, saturation, widening, glue, transient shaper, channel chains).
// Float32Array at RATE, IN PLACE (pass .slice() to keep the dry), deterministic. "wet" on plate/delay is a send added
// to the dry; chorus has a dry/wet `mix`; saturate/widen/glue are inserts.
import { RATE, TAU, sinp, undb } from './dsp.js';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isPrime = (n) => { if (n < 2) return false; for (let d = 2; d * d <= n; d++) if (n % d === 0) return false; return true; };
// Mutually-prime delay lengths are what keeps an FDN from ringing at common multiples.
const nextPrime = (n) => { while (!isPrime(n)) n++; return n; };
const pow2 = (n) => { let p = 1; while (p < n) p <<= 1; return p; };
const sameFirst = (L, R) => { if (!R || R === L) return L.slice(); return R; };

// ---------- biquad (RBJ) ----------
// Coefficients are doubles; filter state is double too so 35 Hz highpasses at 48 kHz don't smear.
export function biquadCoefs(type, f, gain = 0, q = Math.SQRT1_2, fs = RATE) {
  const w = TAU * clamp(f, 10, fs * 0.49) / fs, cs = Math.cos(w), sn = Math.sin(w), al = sn / (2 * q);
  const A = Math.pow(10, gain / 40), sA = 2 * Math.sqrt(A) * al;
  let b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 'lp': b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; break;
    case 'hp': b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = b0; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; break;
    case 'peak': b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; break;
    case 'lowshelf':
      b0 = A * ((A + 1) - (A - 1) * cs + sA); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - sA);
      a0 = (A + 1) + (A - 1) * cs + sA; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sA; break;
    case 'highshelf':
      b0 = A * ((A + 1) + (A - 1) * cs + sA); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - sA);
      a0 = (A + 1) - (A - 1) * cs + sA; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sA; break;
    default: throw new Error(`fx: unknown filter type "${type}"`);
  }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
function run(x, [b0, b1, b2, a1, a2]) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}
// Butterworth Q per section: 12 dB/oct is one section, 24 is two (Q .5412 + 1.3066), 48 is four.
const BUTTER = { 2: [0.7071], 4: [0.5412, 1.3066], 8: [0.5098, 0.6013, 0.8999, 2.5629] };

// bands: [{ type: 'hp'|'lp'|'lowshelf'|'highshelf'|'peak', f, gain (dB), q, order (hp/lp only: 12 | 24, default 12) }].
// Note: a shelf's corner frequency sits at HALF its dB gain (RBJ); the full gain is reached an octave or two beyond.
export function eq(x, bands) {
  for (const b of bands) {
    if ((b.type === 'hp' || b.type === 'lp') && (b.order === 24 || b.order === 48)) {
      for (const q of BUTTER[b.order / 6]) run(x, biquadCoefs(b.type, b.f, 0, q));
    } else run(x, biquadCoefs(b.type, b.f, b.gain ?? 0, b.q ?? Math.SQRT1_2));
  }
  return x;
}

// ---------- FDN reverb ----------
// size scales the delay lengths, decay is RT60 (s) at low frequencies, damp is absorption per round trip (0 bright .. 0.9 dark).
export const REVERBS = {
  room: { size: 0.5, decay: 0.55, predelay: 0.004, damp: 0.35, wet: 0.2, mod: 0.2 },  // small, near-field: glues without a "tail"
  plate: { size: 0.85, decay: 1.8, predelay: 0.012, damp: 0.22, wet: 0.2, mod: 0.35 }, // bright and dense, the classic vocal/keys send
  hall: { size: 1.5, decay: 3.2, predelay: 0.025, damp: 0.42, wet: 0.2, mod: 0.5 },    // big, dark; the predelay keeps the dry note articulate
};
const BASE_MS = [29.7, 37.1, 41.1, 43.7, 53.3, 59.9, 67.3, 79.1];
// Sylvester-Hadamard rows (±1): L and R use orthogonal input/output taps -> decorrelated stereo tail.
const had = (r) => Array.from({ length: 8 }, (_, c) => (popcount(r & c) & 1 ? -1 : 1));
const popcount = (v) => { let n = 0; while (v) { n += v & 1; v >>= 1; } return n; };
const IN_L = had(1), IN_R = had(2), OUT_L = had(3), OUT_R = had(5);
const WET_CAL = 2.5; // wet=1 on the plate ≈ dry energy per side; /rt^0.25 keeps presets within ~4 dB of each other

export function plate(L, R, o = {}) {
  const c = { ...REVERBS[o.preset || 'plate'], ...o };
  const n = L.length, size = c.size, rt = Math.max(0.05, c.decay), d = clamp(c.damp, 0, 0.95);
  const lens = BASE_MS.map((ms) => nextPrime(Math.max(64, Math.round(ms * size * RATE / 1000))));
  // `decay` is the RT60 of the whole tail: damping shortens the bright start, so the lows get ~20% extra (see test/fx.test.js).
  const rtEff = rt * (1 + 0.22 * Math.min(1, d / 0.15));
  const gain = lens.map((l) => Math.pow(10, -3 * l / (rtEff * RATE)));      // -60 dB after rtEff seconds
  const dep = lens.map((l) => Math.min(c.mod * 3, l / 8));                // samples of modulation depth; ~3 is inaudible as pitch but kills flutter echoes
  const bufs = lens.map((l, j) => new Float32Array(pow2(l + Math.ceil(dep[j]) + 4)));
  const masks = bufs.map((b) => b.length - 1);
  const rate = lens.map((_, j) => (0.23 + 0.11 * j) / RATE), ph = lens.map((_, j) => j / 8);
  const lp = new Float64Array(8), s = new Float64Array(8), ap = new Float64Array(8);
  const pre = Math.round(c.predelay * RATE), pdL = new Float32Array(pre + 1), pdR = new Float32Array(pre + 1);
  // Two input allpasses per side thicken a single click into a burst before it hits the FDN (early density).
  const apLen = (ms) => nextPrime(Math.round(ms * (0.5 + 0.5 * size) * RATE / 1000));
  const mkAp = (ms) => ({ buf: new Float32Array(apLen(ms)), k: 0 });
  const apsL = [mkAp(4.7), mkAp(7.9)], apsR = [mkAp(5.3), mkAp(9.1)];
  const apRun = (aps, x) => { for (const a of aps) { const v = a.buf[a.k], u = x + 0.55 * v; a.buf[a.k] = u; x = v - 0.55 * u; a.k = (a.k + 1) % a.buf.length; } return x; };
  const outGain = (c.wet * WET_CAL) / 2 / Math.pow(rt, 0.25);
  let pk = 0;
  for (let i = 0; i < n; i++) {
    let xl = L[i], xr = R[i];
    if (pre > 0) { const a = pdL[pk], b = pdR[pk]; pdL[pk] = xl; pdR[pk] = xr; xl = a; xr = b; pk = pk + 1 > pre ? 0 : pk + 1; }
    xl = apRun(apsL, xl); xr = apRun(apsR, xr);
    let sum = 0;
    for (let j = 0; j < 8; j++) {
      ph[j] += rate[j]; if (ph[j] >= 1) ph[j] -= 1;
      const pos = i - (lens[j] + dep[j] * sinp(ph[j])), i0 = Math.floor(pos), fr = pos - i0, bf = bufs[j], m = masks[j];
      const v = bf[i0 & m] + ((1 - fr) / (1 + fr)) * (bf[(i0 + 1) & m] - ap[j]); ap[j] = v; // allpass interpolation: flat magnitude, unlike linear (which dulls and shortens the tail)
      lp[j] = (1 - d) * v + d * lp[j];
      s[j] = lp[j] * gain[j]; sum += s[j];
    }
    const h = sum * 0.25; let wl = 0, wr = 0;     // Householder: y = s - (2/N)·Σs, an orthogonal mix without a matrix multiply
    for (let j = 0; j < 8; j++) {
      bufs[j][i & masks[j]] = s[j] - h + (xl * IN_L[j] + xr * IN_R[j]) * 0.35;
      wl += s[j] * OUT_L[j]; wr += s[j] * OUT_R[j];
    }
    L[i] += wl * outGain; R[i] += wr * outGain;
  }
  return [L, R];
}

// ---------- delay ----------
// Stereo echo (pingpong: mono input, repeats bounce L, R, L...). Feedback is lowpassed (each repeat darker) and
// highpassed at 120 Hz. The tail past the end of the arrays is cut.
export function delay(L, R, { time = 0.375, feedback = 0.35, pingpong = true, lp = 3500, wet = 0.25 } = {}) {
  const D = Math.max(1, Math.round(time * RATE)), bl = new Float32Array(D), br = new Float32Array(D), fb = Math.min(0.95, feedback);
  const a = 1 - Math.exp(-TAU * lp / RATE), hpk = Math.exp(-TAU * 120 / RATE);
  let lL = 0, lR = 0, hL = 0, hR = 0, pL = 0, pR = 0, k = 0;
  for (let i = 0; i < L.length; i++) {
    const dl = bl[k], dr = br[k];
    lL += a * (dl - lL); lR += a * (dr - lR);
    hL = lL - pL + hpk * hL; hR = lR - pR + hpk * hR; pL = lL; pR = lR; // 1-pole highpass: y = x - x_prev + p·y_prev
    if (pingpong) { bl[k] = (L[i] + R[i]) * 0.5 + fb * hR; br[k] = fb * hL; }
    else { bl[k] = L[i] + fb * hL; br[k] = R[i] + fb * hR; }
    L[i] += dl * wet; R[i] += dr * wet;
    k = k + 1 === D ? 0 : k + 1;
  }
  return [L, R];
}

// ---------- chorus ----------
// Hermite 4-point read: linear interpolation would dull the highs of every wet voice (the "digital" chorus sound).
function hermite(x, pos) {
  const i = Math.floor(pos), t = pos - i, n = x.length;
  const a = i - 1 >= 0 && i - 1 < n ? x[i - 1] : 0, b = i >= 0 && i < n ? x[i] : 0, c = i + 1 >= 0 && i + 1 < n ? x[i + 1] : 0, d = i + 2 >= 0 && i + 2 < n ? x[i + 2] : 0;
  const c1 = 0.5 * (c - a), c2 = a - 2.5 * b + 2 * c - 0.5 * d, c3 = 0.5 * (d - a) + 1.5 * (b - c);
  return ((c3 * t + c2) * t + c1) * t + b;
}
// depth in ms, rate in Hz. Two voices per side (11 / 17 ms), L and R a quarter-cycle apart: wide, mono-safe.
export function chorus(L, R, { depth = 3, rate = 0.4, mix = 0.5 } = {}) {
  const n = L.length, dm = depth * RATE / 1000, bases = [11, 17].map((ms) => ms * RATE / 1000);
  const src = [L.slice(), R.slice()], dry = mix < 1 ? 1 - mix : 0;
  for (let ch = 0; ch < 2; ch++) {
    const out = ch ? R : L, x = src[ch];
    for (let i = 0; i < n; i++) {
      const t = (i / RATE) * rate;
      const v1 = hermite(x, i - (bases[0] + dm * sinp(t + 0.25 * ch)));
      const v2 = hermite(x, i - (bases[1] + dm * sinp(t + 0.5 + 0.25 * ch)));
      out[i] = x[i] * dry + (v1 + v2) * 0.5 * mix;
    }
  }
  return [L, R];
}
// Mono source in, stereo out (new arrays; x is untouched).
export const chorusMono = (x, o) => chorus(x.slice(), x.slice(), o);

// ---------- saturation ----------
// Biased tanh (even harmonics) at 2x oversampling, then a tone lowpass; output RMS matched to the input.
// drive 0..1, mix 0..1, tone 0 (dark, 1.5 kHz) .. 1 (open, 19 kHz).
export function saturate(x, { drive = 0.3, mix = 1, tone = 0.6, even = 0.12 } = {}) {
  const n = x.length;
  let e0 = 0; for (let i = 0; i < n; i++) e0 += x[i] * x[i];
  if (e0 === 0) return x;
  const k = 1 + 8 * clamp(drive, 0, 1), b = clamp(even, 0, 0.5) * Math.min(1, 0.3 + clamp(drive, 0, 1)), t0 = Math.tanh(b), norm = 1 / (k * (1 - t0 * t0));
  const up = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = x[i - 1] ?? x[i], c = x[i], d = x[i + 1] ?? x[i], e = x[i + 2] ?? d;
    up[2 * i] = c; up[2 * i + 1] = (-a + 9 * c + 9 * d - e) / 16; // 4-point midpoint interpolation
  }
  for (let i = 0; i < up.length; i++) up[i] = (Math.tanh(k * up[i] + b) - t0) * norm;
  for (const q of BUTTER[4]) run(up, biquadCoefs('lp', 20000, 0, q, RATE * 2)); // anti-alias before decimating
  const y = new Float32Array(n);
  for (let i = 0; i < n; i++) y[i] = up[2 * i];
  for (const q of BUTTER[2]) run(y, biquadCoefs('lp', 1500 * Math.pow(10, 1.1 * clamp(tone, 0, 1)), 0, q));
  // remove the DC the bias creates (1-pole highpass at ~10 Hz)
  const hk = Math.exp(-TAU * 10 / RATE); let px = 0, py = 0;
  for (let i = 0; i < n; i++) { const v = y[i]; py = v - px + hk * py; px = v; y[i] = py; }
  let e1 = 0; for (let i = 0; i < n; i++) e1 += y[i] * y[i];
  const g = e1 > 0 ? Math.sqrt(e0 / e1) : 1;
  for (let i = 0; i < n; i++) x[i] = x[i] * (1 - mix) + y[i] * g * mix;
  return x;
}

// ---------- M/S widening ----------
// Side signal above 150 Hz scaled by `amount` (1 = unchanged, 0 = mono highs); below 150 Hz untouched (8th-order split).
export function widen(L, R, amount = 1.3) {
  const n = L.length, S = new Float32Array(n);
  for (let i = 0; i < n; i++) S[i] = (L[i] - R[i]) * 0.5;
  const H = S.slice();
  for (const q of BUTTER[8]) run(H, biquadCoefs('hp', 150, 0, q));
  const g = amount - 1;
  for (let i = 0; i < n; i++) { const d = H[i] * g; L[i] += d; R[i] -= d; }
  return [L, R];
}

// ---------- bus compressor ----------
// Stereo-linked RMS detector (15 ms), soft knee, attack/release in ms. threshold in dB RMS (-3 dBFS sine reads -6).
export function glue(L, R, { threshold = -18, ratio = 2, attack = 30, release = 150, makeup = 0, knee = 6 } = {}) {
  const n = L.length, ac = Math.exp(-1 / (attack * 0.001 * RATE)), rc = Math.exp(-1 / (release * 0.001 * RATE)), dk = Math.exp(-1 / (0.015 * RATE));
  const slope = 1 - 1 / Math.max(1, ratio), mk = undb(makeup);
  let ms = 0, gr = 0; // gr: gain reduction in dB, >= 0
  for (let i = 0; i < n; i++) {
    ms = dk * ms + (1 - dk) * (L[i] * L[i] + R[i] * R[i]) * 0.5;
    const lvl = 10 * Math.log10(ms + 1e-12), over = lvl - threshold;
    let target;
    if (2 * over < -knee) target = 0;
    else if (2 * Math.abs(over) <= knee) target = slope * (over + knee / 2) ** 2 / (2 * knee);
    else target = slope * over;
    gr = target > gr ? target + ac * (gr - target) : target + rc * (gr - target);
    const g = undb(-gr) * mk;
    L[i] *= g; R[i] *= g;
  }
  return [L, R];
}

// ---------- transient shaper ----------
// attack / sustain in -1..1 (about ±12 dB). Fast vs slow envelope: fast > slow = hit, fast < slow = tail.
// Level-independent; run on L and R separately.
export function transientShape(x, { attack = 0.3, sustain = 0 } = {}) {
  const n = x.length, k = (ms) => Math.exp(-1 / (ms * 0.001 * RATE));
  const fa = k(0.5), fr = k(20), sa = k(15), sr = k(250), sm = k(1.5);
  let f = 0, s = 0, g = 1;
  for (let i = 0; i < n; i++) {
    const v = Math.abs(x[i]);
    f = v > f ? v + fa * (f - v) : v + fr * (f - v);
    s = v > s ? v + sa * (s - v) : v + sr * (s - v);
    const d = 20 * Math.log10((f + 1e-6) / (s + 1e-6)); // + on a hit, - on the decay
    // Sustain lift peaks at -12 dB and fades out by -24 (a much lower fast envelope is silence, not a tail).
    const m = -d, gdb = d > 0 ? attack * Math.min(d, 12) : sustain * (m < 12 ? m : Math.max(0, 24 - m));
    g = sm * g + (1 - sm) * undb(gdb);
    x[i] *= g;
  }
  return x;
}

// ---------- channels ----------
// One chain per instrument class. Each step is { fx, ...options }; delay takes `beats` (converted with the song's bpm).
export const CHANNELS = {
  // Drums: cut sub rumble, add the hit, a touch of drive, a SMALL room.
  drums: [
    { fx: 'eq', bands: [{ type: 'hp', f: 30 }, { type: 'peak', f: 350, gain: -2, q: 1 }, { type: 'highshelf', f: 9000, gain: 1.5 }] },
    { fx: 'transient', attack: 0.3, sustain: 0 },
    { fx: 'saturate', drive: 0.25, mix: 0.5, tone: 0.7 },
    { fx: 'plate', preset: 'room', wet: 0.1 },
  ],
  // Keys: highpass for the bass, chorus for width, plate behind the lead.
  keys: [
    { fx: 'eq', bands: [{ type: 'hp', f: 120 }, { type: 'peak', f: 300, gain: -1.5, q: 1 }] },
    { fx: 'chorus', depth: 3, rate: 0.35, mix: 0.35 },
    { fx: 'plate', preset: 'plate', wet: 0.16 },
  ],
  // Pads: 150 Hz - 9 kHz band, slow chorus, widened, long hall (far field).
  pad: [
    { fx: 'eq', bands: [{ type: 'hp', f: 150 }, { type: 'lp', f: 9000 }] },
    { fx: 'chorus', depth: 5, rate: 0.2, mix: 0.45 },
    { fx: 'widen', amount: 1.4 },
    { fx: 'plate', preset: 'hall', wet: 0.28 },
  ],
  // Bass: harmonics for phone speakers; NO reverb, no widening (dry and centred).
  bass: [
    { fx: 'eq', bands: [{ type: 'hp', f: 35, order: 24 }, { type: 'peak', f: 250, gain: -2, q: 1 }] },
    { fx: 'saturate', drive: 0.35, mix: 0.4, tone: 0.35 },
  ],
  // Lead: presence, dotted-eighth ping-pong delay, plate.
  lead: [
    { fx: 'eq', bands: [{ type: 'hp', f: 180 }, { type: 'peak', f: 3000, gain: 1.5, q: 0.8 }] },
    { fx: 'delay', beats: 0.75, feedback: 0.35, pingpong: true, lp: 3500, wet: 0.18 },
    { fx: 'plate', preset: 'plate', wet: 0.14 },
  ],
  // Plucks/arps: eighth-note echoes, a room (not a hall).
  pluck: [
    { fx: 'eq', bands: [{ type: 'hp', f: 150 }] },
    { fx: 'delay', beats: 0.5, feedback: 0.3, pingpong: true, lp: 4500, wet: 0.14 },
    { fx: 'plate', preset: 'room', wet: 0.12 },
  ],
  // Mix bus: gentle 2:1 glue (about 2 dB of reduction at peaks), nothing else; the master chain owns loudness.
  bus: [
    { fx: 'glue', threshold: -18, ratio: 2, attack: 30, release: 150, makeup: 1 },
  ],
};

const STEPS = {
  eq: (L, R, s) => { eq(L, s.bands); eq(R, s.bands); },
  saturate: (L, R, s) => { saturate(L, s); saturate(R, s); },
  transient: (L, R, s) => { transientShape(L, s); transientShape(R, s); },
  chorus: (L, R, s) => chorus(L, R, s),
  plate: (L, R, s) => plate(L, R, s),
  delay: (L, R, s, bpm) => delay(L, R, s.beats != null ? { ...s, time: s.beats * 60 / bpm } : s),
  widen: (L, R, s) => widen(L, R, s.amount),
  glue: (L, R, s) => glue(L, R, s),
};
// Run a chain in place. R may be omitted/null/identical to L for a mono source (it becomes a copy). Returns [L, R].
export function applyChain(L, R, chain, { bpm = 100 } = {}) {
  R = sameFirst(L, R);
  for (const s of chain) {
    const f = STEPS[s.fx];
    if (!f) throw new Error(`fx: unknown chain step "${s.fx}"`);
    f(L, R, s, bpm);
  }
  return [L, R];
}
