// What makes a written score sound machine-made, as far as the notes show it (music.md, "Machine tells").
// score: parseAbc() output, text: its ABC. Returns one line per tell found, empty when the score reads as played.
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

export function tells(score, text = '') {
  const out = [], { events, voices, barLen } = score, bars = Math.round(score.length / barLen);
  const pitched = events.filter((e) => voices[e.voice].inst !== 'drums'), barOf = (e) => Math.floor(e.beat / barLen + 1e-6);
  if (bars < 8 || !pitched.length) return out;

  if (new Set(pitched.map((e) => e.vel)).size === 1 && !pitched.some((e) => e.accent)) out.push('every note at the same level: shape the phrases with !p! … !f!, !crescendo(!, and accent the strong beats');
  for (const [id, v] of Object.entries(voices)) {
    const hits = events.filter((e) => e.voice === id);
    if (v.inst === 'drums' && hits.length >= 16 && new Set(hits.map((e) => e.vel)).size === 1 && !hits.some((e) => e.accent)) out.push(`drums ${id}: every hit at one level, no ghost notes: add soft snare ghosts (!pp!) and accented backbeats`);
  }

  // the same bar as four bars before, in every voice, for 8 bars running: a 4-bar block pasted 3+ times
  const sig = Array.from({ length: bars }, () => []);
  for (const e of events) { const b = barOf(e); if (b < bars) sig[b].push(`${e.voice}:${(e.beat - b * barLen).toFixed(3)}:${e.midi}:${e.dur}:${e.vel}`); }
  const key4 = sig.map((s) => s.sort().join('|'));
  let run = 0, worst = 0, at = 0;
  for (let b = 4; b < bars; b++) { run = key4[b] && key4[b] === key4[b - 4] ? run + 1 : 0; if (run > worst) { worst = run; at = b - run + 1; } }
  if (worst >= 8) out.push(`bars ${at - 3}–${at + worst} repeat one 4-bar block unchanged: change every 4th bar (a fill, a dropped voice, a new top note) and every 8th more`);

  const first = Object.keys(voices).map((id) => events.find((e) => e.voice === id)).filter(Boolean);
  if (first.length >= 3 && first.every((e) => barOf(e) === 0)) out.push(`all ${first.length} voices start in bar 1: bring them in in layers (two first, the rest over 2-8 bars)`);

  for (const [id, v] of Object.entries(voices)) {
    const m = pitched.filter((e) => e.voice === id).map((e) => e.midi);
    if (v.role === 'melody' && m.length >= 16 && Math.max(...m) - Math.min(...m) <= 7) out.push(`melody ${id} stays within ${Math.max(...m) - Math.min(...m)} semitones: lift it at the peak (a step up, the octave) and let it fall at the end`);
  }

  // more than six different notes sounding at once between C3 and C5 for over half the time (sampled every half beat)
  let slices = 0, crowded = 0;
  for (let t = 0; t < score.length; t += 0.5, slices++) if (new Set(pitched.filter((e) => e.midi >= 48 && e.midi < 72 && e.beat <= t + 1e-6 && e.beat + e.dur > t + 1e-6).map((e) => e.midi)).size > 6) crowded++;
  if (crowded > slices / 2) out.push(`more than six notes at once between C3 and C5 ${Math.round((crowded / slices) * 100)} % of the time: thin the chords, move pads up or the bass down`);

  // the ending: the lowest note still sounding at the last onset is the home note of the last key, at a real level
  const end = Math.max(...pitched.map((e) => e.beat)), last = pitched.filter((e) => e.beat === end);
  const low = pitched.filter((e) => e.beat <= end && e.beat + e.dur > end).reduce((a, e) => (e.midi < a.midi ? e : a)), tonic = [...text.matchAll(/(?:^K:|\[K:)\s*([A-G])([#b]?)/gm)].at(-1);
  if (tonic && (((low.midi % 12) + 12) % 12) !== (PC[tonic[1]] + (tonic[2] === '#' ? 1 : tonic[2] === 'b' ? -1 : 0) + 12) % 12) out.push(`ends on ${NAMES[low.midi % 12]}, not the home note ${tonic[1]}${tonic[2]}: close with a cadence (V → I) or a held tonic`);
  if (Math.max(...last.map((e) => e.vel)) <= 0.26) out.push('ends fading at pp: land the last chord or one hit at full voice and let it ring');
  return out;
}
