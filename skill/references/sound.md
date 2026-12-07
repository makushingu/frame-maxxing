# Sound

Read this when you place effects, mix music and voice, or check a film's audio before delivery. Music writing is in [music.md](music.md); measurements are in [qa.md](qa.md).

## The model

- Declare a hit on the same line as the motion: `tl.to('.card', {...}, FM.sfx('thud', 5.6))`. `FM.sfx` returns `t`, so picture and sound cannot drift apart.
- `t` is the frame where the event is visible: the landing, the cut, the first frame of the title. Effects with a lead-in (`riser`, `reverse`, `whoosh`, `whip`) start before `t` and peak on it. 
- Options: `gain` (multiplier), `pan` (-1 left, +1 right), `pitch` (multiplier), `note` (scale degree, for tuned effects), `dur` (seconds, for stretchable ones).
- `fm sound` renders `assets/sound.wav` from music, hits and ducking; `fm render` re-runs it; `fm sound --off` silences. `fm sound --list` prints every effect with its description.
- Custom effect: `fm sfx "soft glass whoosh" -o assets/sfx/glass.wav` designs one from words (about 35 designed effects: whoosh, riser, impact, sub-drop, click, pop, chime, glitch, typing, shutter, swipe, shimmer). Each take is auto-checked; `--seed n` gives another take; `--list` shows the vocabulary. Place the file with `<audio src="assets/sfx/glass.wav" data-start="2.4" data-volume="0.8"></audio>`. Also `data-duration`, `data-media-start`, `data-playback-rate`. Such files are not ducked; set `data-volume` by ear.

## When to hit, when not to

- Sound accents events; it does not narrate motion. One visible action, one sound. Continuous drift, parallax and idle loops stay silent.
- Over a real track, at most one effect per cut, and about half the cuts get none. The beat is already the cut's sound.
- Budget for a 20-40 s film: one `riser`/`reverse`, one `impact` or `stamp` on the hero, one `subdrop` under the final reveal or end card. A 90 s film can take about five structural hits.
- Density: under 1.5 effects per second; never three distinct effects within 150 ms. If two events share a frame, keep the bigger.
- Never the same effect twice in a row unchanged: thirty identical whooshes irritate.
- Match the material on screen (`paper`, `shutter`, `ding`); avoid game bleeps and notification tones unless it is a game.
- Silence is a tool. Cut the music and effects 0.15-0.4 s before the hero moment; the hit after a gap sounds louder than any gain boost. Put the payoff hit into the pause, not on top of the previous sound.

## Sync

- Land the sound on the visual event frame, not on the start of the tween. A hit 1-2 frames (40-80 ms) early reads as anticipation; 2+ frames late reads as lag. Never late.
- Anticipation sounds end on the event: a `riser` of 0.8-1.4 s, then `FM.sfx('riser', t, { dur: 1.2 })` with `t` at the title slam. Leave 60-100 ms of clear air between the end of a swell and the impact, so the impact is heard as its own event.
- Snap `t` to the grid when music is a real track: pass `FM.beat(n)` or `FM.downbeat(n)` as `t`, so the hit sits on the pulse. Off-grid hits fight the beat unless they are deliberately offbeat accents.

## Motion to effect

| Motion on screen | Effect | Notes |
|---|---|---|
| Photo/note slapped down, stamp | `paper`, `stamp` | `ding` after a stamp for success |
| Small element appears (chip, badge, icon) | `pop` | `note` follows the scale; vary per item |
| Row, bar or list item arrives in a stagger | `tick` | `pitch` 0.9-1.15, gain stepping down |
| Button press, cursor click | `click` | on the contact frame, pan to the cursor |
| Card or object lands on a surface | `thud` | `pitch` 0.8 for heavy, 1.2 for light |
| Slide, wipe, swipe past | `whoosh` | peaks at ~50-60% of its length; keep `dur` 0.25-0.6 |
| Fast camera whip, hard slide-out | `whip` | 0.2-0.25 s, brighter, no body |
| Hard cut on the beat (tech montage) | `hit` | kick plus click; use for the cut, not the scene |
| Title slam, hero reveal | `impact` | once or twice per film, with `riser` before |
| Build toward a reveal or the drop | `riser` or `reverse` | `dur` 0.8-1.4 s, ends on `t` |
| Heavy reveal, end card, drop | `subdrop` | under `impact`; `dur` 1.4-2 s |
| Number counting up | `count` | set `dur` equal to the counter tween |
| Typing in a field or terminal | `type` | `dur` equal to the typing tween |
| Underline, circle or pen stroke | `draw` | `dur` equal to the stroke tween |
| Success, something right | `ding` | `note` 1 for tonic, 5 to lift |
| Reveal, end card, sonic logo | `chime` | two rising notes, tuned to the key |
| Highlight, star, glow | `sparkle` | soft; gain 0.5-0.7 |
| Screenshot, photo captured | `shutter` | on the flash frame |
| Glitch cut, data corrupting, screen switch | `glitch` | `dur` 0.2-0.4 s, exactly the glitch tween |

## Layering

- A convincing hit is 2-4 layers peaking together: a transient (crack above 2 kHz), a body (80-800 Hz), a sub (below 120 Hz), and a tail. Built-ins already combine these; for a larger moment stack two effects on the same `t`: `FM.sfx('impact', t)` plus `FM.sfx('subdrop', t, { gain: 0.8 })`.
- Give each layer its own band. Two layers sharing 150-250 Hz turn to mud. Do not stack three body sounds.
- Lead an impact with a `riser` or `whoosh`, never a second impact.
- A swipe that ends in empty space gets no landing sound.

## Variation

- Repeated events must differ. Per repetition, vary `pitch` by +-3-8%, `gain` by +-1-2 dB (0.85-1.15), and `pan` with position. Alternate two different effects (`pop` and `tick`) for long lists.
- No machine-gun repeats: never the same effect closer than 120 ms unless it is `type` or `count`, which already contain their own rhythm.
- Keep one timbre family per film.

```js
['a','b','c','d'].forEach((id, i) =>
  tl.from('#chip-' + id, { y: 20, opacity: 0, duration: 0.3 },
    FM.sfx('pop', 3 + i * 0.18, { pitch: 1 + i * 0.05, gain: 0.9 - i * 0.07, pan: -0.4 + i * 0.27 })));
```

## Panning

- Centre hits, risers and subs; pan only light, high effects (`click`, `pop`, `tick`, `sparkle`). Pan with on-screen x: `pan = (x / width - 0.5) * 1.2`. Cap at +-0.7; full-hard pans collapse on a phone speaker.
- Fold to mono and check hits keep their body.

## Mix and levels

- The music bed is levelled to -18 LUFS alone, effects are levelled against it, and the master is normalised to -14 LUFS with a limiter. Do not fight that with large gains; change `gain` by 0.1-0.3 steps.
- Over a real track effects start -8 dB under it. Adjust with `FM.music({ sfx: dB })`: -4 to -6 for a sparse, quiet track, -10 to -12 for a dense, loud one.
- Narration: `fm voice "<text>" --engine piper|openai|elevenlabs|cmd [--at s]` writes `assets/voice.wav` (48 kHz mono, -14 LUFS), `voice.json` and `<audio id="fm-voice">`; a user's file goes in the same tag. Keys only from `$OPENAI_API_KEY`, `$ELEVENLABS_API_KEY` (`$PIPER_MODEL` for piper); `--cmd "tts {text} -o {out}"` runs any program without a shell. `fm sound` ducks the music ~10 dB under the speech (word timings from `fm captions`, else the voice's own level), carves 1-4 kHz, bed ~12 LU under the voice. Keep hits off the words: in the pauses, or on a word's first frame.
- Low end: output is high-passed at 30 Hz. One owner of the sub at a time; under a loud kick or bass, set `subdrop` gain to 0.6.
- Keep `sparkle`, `shutter`, `tick` (above 6 kHz) low: they vanish on laptops and sting on earbuds.
- Targets: -14 LUFS, true peak at or under -1 dBTP, no unplanned silence (`fm qa` measures). Fix with `gain` and the `sfx` offset.

## Ending

- A score ends itself (a ring, a button hit, a dead stop: music.md); the built-in generator takes `FM.music({ ending: 'ring' | 'button' | 'stop' })`. Land a `chime` or `impact` on the logo, let the tail ring, keep the last 0.5 s clear of other effects.

## Before delivery

You cannot hear the film; check what can be measured and ask the user to listen.
1. Read the `fm sound` report: every hit listed with its time; match each to a still of its frame (`fm still <dir> --at t`).
2. The `energy` line: the loudest stretches are the hero, the drop and the end card, not a stray whoosh.
3. No effect within 150 ms of another, none on top of a spoken word, every planned silence empty.
4. `fm qa`: -14 LUFS, true peak at or under -1 dBTP, no unplanned silence. Fix, re-render, re-measure.
5. In the report: audio measured (with numbers), not listened to; real track, written score or generator fallback.
