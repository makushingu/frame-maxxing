import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RATE, biquad, rng } from '../src/dsp.js';
import { SFX, audit, finish, lufsMax, match, take, truePeak, zzParse, zzfx } from '../src/sfx.js';
import { readJson } from '../src/project.js';

const FM = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'fm.js');
const flat = (sig) => (Array.isArray(sig) ? sig : [sig]);

test('every design renders a clean, finite, deterministic take', () => {
  assert.ok(Object.keys(SFX).length >= 30);
  for (const name of Object.keys(SFX)) {
    for (const seed of [0, 7]) {
      const a = take(name, {}, seed), b = take(name, {}, seed);
      assert.deepEqual(a.warnings, [], `${name} seed ${seed}: ${a.warnings.map((w) => w.msg).join('; ')}`);
      const ca = flat(a.sig), cb = flat(b.sig);
      for (let c = 0; c < ca.length; c++) {
        assert.ok(ca[c].every(Number.isFinite), `${name} has NaN`);
        assert.ok(Buffer.from(ca[c].buffer).equals(Buffer.from(cb[c].buffer)), `${name} seed ${seed} is not deterministic`);
      }
      assert.ok(a.lead >= 0 && a.lead <= ca[0].length / RATE);
    }
    const o = take(name, {}, 1);
    assert.ok(!Buffer.from(flat(o.sig)[0].buffer).equals(Buffer.from(flat(take(name, {}, 0).sig)[0].buffer)) || !/r\(\)|noise\(/.test(String(SFX[name].fn)), `${name}: another seed gives the same take`);
  }
});

test('parameters reach the designs: dur stretches, pitch and intensity stay clean', () => {
  const len = (o) => flat(take('whoosh', o, 0).sig)[0].length / RATE;
  assert.ok(Math.abs(len({ dur: 1.2 }) - 1.2) < 0.05);
  for (const o of [{ pitch: 0.6, intensity: 0 }, { pitch: 1.6, intensity: 1 }]) for (const name of ['impact', 'whoosh', 'success', 'laser', 'riser']) assert.deepEqual(take(name, o, 0).warnings, [], `${name} ${JSON.stringify(o)}`);
});

test('the audit names what is wrong with a take', () => {
  const sine = (sec, f = 220, a = 0.5) => Float32Array.from({ length: Math.round(sec * RATE) }, (_, i) => a * Math.sin((2 * Math.PI * f * i) / RATE));
  const codes = (x, allow) => audit(x, allow).map((w) => w.code);
  const ring = sine(1.2).map((v, i) => v * Math.exp(-i / RATE / 0.15));
  assert.deepEqual(codes(finish(ring)), []);
  assert.ok(codes(finish(ring.slice(0, RATE * 0.12))).includes('cut'), 'a decay stopped at -6 dB is a cut tail');
  assert.ok(codes(ring.map((v) => Math.max(-0.3, Math.min(0.3, v)))).includes('clip'));
  assert.ok(codes(ring.map((v) => v + 0.05)).includes('dc'));
  assert.ok(codes(sine(0.3)).includes('edge'));
  const clicked = ring.slice(); clicked[RATE * 0.3] += 0.2;
  assert.ok(codes(clicked).includes('clicks'));
  const gap = ring.slice(); gap.fill(0, RATE * 0.1, RATE * 0.12);
  assert.ok(codes(gap).includes('gap'));
  assert.deepEqual(codes(new Float32Array(1000)), ['silent']);
  assert.deepEqual(codes(Float32Array.from([0, NaN, 0])), ['nan']);
  assert.ok(!codes(clicked, 'clicks').includes('clicks'), 'a design may allow a finding');
});

test('true peak and momentary loudness', () => {
  const x = Float32Array.from({ length: RATE }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / RATE));
  assert.ok(Math.abs(lufsMax([x, x]) - -20) < 0.2);
  const y = Float32Array.from({ length: 4801 }, (_, i) => Math.sin(Math.PI * i / 2 + Math.PI / 4) * Math.sin(Math.PI * i / 4800) ** 2); // fs/4 at 45°: samples at 0.707, true peak 1
  assert.ok(truePeak(y) > -0.2 && truePeak(y) < 0.2, `${truePeak(y)}`);
  assert.ok(Math.max(...y) < 0.71);
});

test('words pick a design, set its knobs and say what they did not understand', () => {
  const m = match('a big whoosh when the logo flies in');
  assert.equal(m.pick, 'whoosh');
  assert.equal(m.mods.intensity, 0.9);
  assert.deepEqual(m.unknown, []);
  assert.equal(match('camera shutter').pick, 'shutter');
  assert.equal(match('sub drop, 2 seconds').pick, 'subdrop');
  assert.equal(match('sub drop, 2 seconds').mods.dur, 2);
  assert.equal(match('tape stop').pick, 'powerdown');
  assert.equal(match('typing on a keyboard').pick, 'type');
  assert.equal(match('reverse cymbal').pick, 'reverse');
  assert.equal(match('8-bit coin pickup').pick, 'coin');
  assert.equal(match('notifications').pick, 'notify');
  const none = match('a kazoo solo');
  assert.equal(none.pick, null);
  assert.equal(none.closest.length, 3);
  assert.deepEqual(match('a zorbly whoosh').unknown, ['zorbly']);
});

const FOLEY = ['step', 'breath', 'swarm', 'machine', 'rattle', 'pour', 'zipper', 'scroll'];
const variants = () => FOLEY.flatMap((name) => (SFX[name].kinds?.split(' ') ?? [undefined]).map((kind) => ({ name, kind })));

test('every kind of the foley families is clean at the extremes, and a bad kind is named', () => {
  for (const { name, kind } of variants()) for (const o of [{}, { pitch: 0.6, intensity: 0 }, { pitch: 1.6, intensity: 1 }, { dur: 0.6 }]) {
    const a = take(name, { ...o, kind }, 3);
    assert.deepEqual(a.warnings, [], `${name} ${kind} ${JSON.stringify(o)}: ${a.warnings.map((w) => w.msg).join('; ')}`);
    assert.equal(a.kind, kind);
    if (!o.dur) assert.ok(Buffer.from(flat(a.sig)[0].buffer).equals(Buffer.from(flat(take(name, { ...o, kind }, 3).sig)[0].buffer)));
  }
  assert.throws(() => take('step', { kind: 'sand' }), /step has no kind "sand": wood, gravel, metal/);
  assert.equal(take('tick', { kind: 'wood' }).kind, undefined);
});

test('the foley families sound distinct: spectrum, length and envelope differ for every pair', () => {
  const en = (x) => x.reduce((a, v) => a + v * v, 0);
  const feat = (x) => {
    const e0 = en(x), lo = en(biquad(x, 'lp', 500)) / e0, mid = en(biquad(x, 'lp', 2000)) / e0 - lo, hi = en(biquad(x, 'hp', 5000)) / e0;
    const F = 480, env = Array.from({ length: Math.floor(x.length / F) }, (_, f) => Math.sqrt(en(x.subarray(f * F, f * F + F)) / F)), pk = Math.max(...env);
    let rough = 0; for (let i = 1; i < env.length; i++) rough += Math.abs(env[i] - env[i - 1]) / pk;
    return { bands: [lo, mid, 1 - lo - mid - hi, hi], dur: x.length / RATE, fill: env.reduce((a, v) => a + v, 0) / env.length / pk, rough: rough / env.length };
  };
  const dist = (a, b) => a.bands.reduce((s, v, i) => s + Math.abs(v - b.bands[i]), 0) + Math.abs(Math.log2(a.dur / b.dur)) + Math.abs(a.fill - b.fill) + 2 * Math.abs(a.rough - b.rough);
  const all = variants().map(({ name, kind }) => ({ id: `${name}:${kind ?? ''}`, f: feat(flat(take(name, { kind }, 0).sig)[0]) }));
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(dist(all[i].f, all[j].f) > 0.4, `${all[i].id} and ${all[j].id} are too alike`);
});

test('words reach the foley families and their kinds', () => {
  const pick = (w) => { const m = match(w); return [m.pick, m.mods.kind]; };
  assert.deepEqual(pick('footsteps on gravel'), ['step', 'gravel']);
  assert.deepEqual(pick('heavy metal footsteps'), ['step', 'metal']);
  assert.deepEqual(pick('keys jingling'), ['rattle', 'keys']);
  assert.deepEqual(pick('a gust of wind'), ['breath', 'gust']);
  assert.deepEqual(pick('a deep inhale'), ['breath', 'inhale']);
  assert.deepEqual(pick('crowd murmur'), ['swarm', 'crowd']);
  assert.deepEqual(pick('robot servo'), ['machine', 'servo']);
  assert.deepEqual(pick('pouring water'), ['pour', undefined]);
  assert.deepEqual(pick('mouse wheel'), ['scroll', undefined]);
  assert.deepEqual(pick('unzip a jacket'), ['zipper', undefined]);
  assert.equal(match('typing on a keyboard').pick, 'type');
});

test('ZzFX numbers: parsed in every pasted form, rendered with the expected length and pitch', () => {
  const p = zzParse('1,0,440,0,.5,.1');
  assert.equal(p.frequency, 440); assert.equal(p.randomness, 0); assert.equal(p.sustainVolume, 1); assert.equal(p.shapeCurve, 1);
  assert.deepEqual(zzParse('zzfx(...[1,0,440,0,.5,.1])'), p);
  assert.deepEqual(zzParse('[1, 0, 440, 0, 0.5, 0.1]'), p);
  assert.deepEqual(zzParse('zzfx(1,0,440,,.5)'), p);
  assert.equal(zzParse('').frequency, 220);
  assert.throws(() => zzParse('1,x'), /"x" is not a number \(randomness\)/);
  assert.throws(() => zzParse(Array(22).fill(1).join(',')), /at most 21/);
  const hz = (x, a, b) => { let n = 0; for (let i = Math.floor(a * RATE) + 1; i < b * RATE; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return n / (b - a); };
  const near = (v, want, tol = 0.02) => assert.ok(Math.abs(v / want - 1) < tol, `${v} vs ${want}`);
  const x = zzfx(p, rng(0));
  near(x.length / RATE, 0.6, 0.001);
  near(hz(x, 0.05, 0.45), 440);
  near(hz(zzfx(zzParse('1,0,440,0,.5,.1,2'), rng(0)), 0.05, 0.45), 440); // saw
  near(hz(zzfx(zzParse('1,0,440,0,.5,.1,5'), rng(0)), 0.05, 0.45), 440); // square
  near(zzfx(zzParse('1,0,440,.1,.2,.3,,,,,,,,,,,.15,,.1'), rng(0)).length / RATE, 0.85, 0.001); // attack + decay + sustain + release + delay
  near(hz(zzfx(zzParse('1,0,440,0,.4,.1,0,1,0,0,220,.2'), rng(0)), 0.25, 0.38), 660); // pitch jump at 0.2 s
  near(hz(zzfx(zzParse('1,0,440,0,.5,.1,0,1,2'), rng(0)), 0.25, 0.35), 440 + 1000 * 0.3, 0.03); // slide 2 = +1000 Hz/s
  const r1 = hz(zzfx(zzParse('1,.2,440,0,.5,.1'), rng(1)), 0.05, 0.45), r2 = hz(zzfx(zzParse('1,.2,440,0,.5,.1'), rng(2)), 0.05, 0.45);
  assert.ok(r1 !== r2 && Math.abs(r1 / 440 - 1) <= 0.2 && Math.abs(r2 / 440 - 1) <= 0.2, 'randomness varies the pitch per seed, within its range');
  const a = take('zzfx', { zz: '1,.05,500,.01,.2,.3,2,,-10,,,,,.5,,,.1' }, 4), b = take('zzfx', { zz: '1,.05,500,.01,.2,.3,2,,-10,,,,,.5,,,.1' }, 4);
  assert.ok(Buffer.from(a.sig.buffer).equals(Buffer.from(b.sig.buffer)), 'same seed, same take');
  assert.deepEqual(a.warnings, []);
});

test('fm sfx writes a 48 kHz stereo WAV and one line per take', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-sfx-'));
  const run = (...a) => spawnSync(process.execPath, [FM, 'sfx', ...a], { encoding: 'utf8' });
  const r = run('a soft UI click', '-o', join(dir, 'c.wav'), '--n', '2');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /c-1\.wav: click \([\d.]+ s, hit at [\d.]+ s, peak -[\d.]+ dBTP, -[\d.]+ LUFS-M, clean, seed 0/);
  assert.match(r.stdout, /c-2\.wav: click .*seed 1/);
  const b = readFileSync(join(dir, 'c-1.wav'));
  assert.equal(b.readUInt16LE(22), 2);
  assert.equal(b.readUInt32LE(24), 48000);
  assert.equal(b.readUInt16LE(34), 24);
  assert.equal(spawnSync(process.execPath, [FM, 'sfx', 'boom', '-o', join(dir, 'b.wav'), '--bits', '16'], { encoding: 'utf8' }).status, 0);
  assert.equal(readFileSync(join(dir, 'b.wav')).readUInt16LE(34), 16);
  assert.match(run('a kazoo solo').stdout, /^no design for "a kazoo solo"; closest: \w+, \w+, \w+/);
  const z = run('--zz', 'zzfx(...[1,0,440,0,.5,.1])', '-o', join(dir, 'z.wav'));
  assert.match(z.stdout, /z\.wav: zzfx \(0\.6\d s, .* clean/, z.stderr);
  assert.match(run('gravel footsteps', '-o', join(dir, 's.wav')).stdout, /s\.wav: step gravel \(/);
  assert.match(run('step', '--kind', 'metal', '-o', join(dir, 's.wav')).stdout, /step metal/);
  assert.match(run('--zz', '1,x').stderr, /not a number/);
  assert.equal(run('--list').stdout.split('\n').filter((l) => /^ {2}\w/.test(l)).length, Object.keys(SFX).length);
});

test('readJson reads UTF-8, UTF-8 with a BOM and UTF-16 LE/BE files (PowerShell >)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-json-')), obj = { name: 'café ✓', n: [1, 2] }, text = JSON.stringify(obj);
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const be = Buffer.from(le); be.swap16();
  const files = { 'a.json': Buffer.from(text), 'b.json': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]), 'le.json': le, 'be.json': be };
  for (const [f, data] of Object.entries(files)) { writeFileSync(join(dir, f), data); assert.deepEqual(readJson(join(dir, f)), obj, f); }
});
