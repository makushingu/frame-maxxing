# Sound

Read this when you place effects, mix music and voice, or check a film's audio before delivery. Music writing is in [music.md](music.md); measurements are in [qa.md](qa.md).

## The model

- Declare a hit on the same line as the motion: `tl.to('.card', {...}, FM.sfx('thud', 5.6))`. `FM.sfx` returns `t`, so picture and sound cannot drift apart.
- `t` is the frame where the event is visible: the landing, the cut, the first frame of the title. Effects with a lead-in (`riser`, `reverse`, `whoosh`, `whip`, an `inhale`) start before `t` and peak on it.
- Options: `gain` (multiplier), `pan` (-1 left, +1 right), `pitch` (multiplier), `intensity` (0-1), `note` (scale degree, tuned effects), `dur` (seconds, stretchable ones), `kind` (variant, foley families below), `zz` (ZzFX numbers).
- `fm sound` renders `assets/sound.wav` from music, hits and ducking; `fm render` re-runs it; `fm sound --off` silences; `fm sound --list` prints every effect.
- One effect on its own: `fm sfx "soft glass whoosh" -o assets/sfx/glass.wav` picks a design from plain words (about 50: whoosh, riser, impact, sub-drop, click, pop, chime, glitch, typing, shutter, footsteps, keys...). Each take is auto-checked and re-rendered with a new seed when it fails; `--seed n` gives another take, `--kind`, `--dur`, `--pitch` (semitones) steer it. Place a file with `<audio src="assets/sfx/glass.wav" data-start="2.4" data-volume="0.8"></audio>`. Files are not ducked: set `data-volume` by ear.

## Foley families

The first kind is the default; words pick one too (`fm sfx "footsteps on gravel"`).

| Design | Kinds | Use |
|---|---|---|
| `step` | `wood`, `gravel`, `metal` | a person walking in or out; about two steps a second, `dur` sets how many |
| `breath` | `exhale`, `inhale`, `gust` | relief after a reveal; an `inhale` peaks on `t` before a big moment; `gust` is wind |
| `swarm` | `insects`, `crowd` | bugs, an audience murmur under a stage or launch shot |
| `machine` | `hum`, `servo`, `printer` | a motor spinning, a robot arm, a printer or plotter at work |
| `rattle` | `chain`, `keys`, `dice` | loose metal, a key bunch, dice thrown |
| `pour`, `zipper`, `scroll` | | a drink filling, a bag opened, a mouse-wheel flick through a page |

`FM.sfx('step', 1.2, { kind: 'gravel', dur: 3 })`.

## ZzFX numbers

`fm sfx --zz "1,.05,220,0,0,.1"` renders a sound in the 20-number ZzFX format (volume, randomness, frequency, attack, sustain, release, shape, shapeCurve, slide, deltaSlide, pitchJump, pitchJumpTime, repeatTime, noise, modulation, bitCrush, delay, sustainVolume, decay, tremolo; a 21st, filter, is read). Paste the array, `[...]` or `zzfx(...[...])`; an empty slot keeps the default. In a film: `FM.sfx('zzfx', t, { zz: '...' })`. The seed draws the randomness, so a take is repeatable; volume is ignored (effects are levelled). Use it for game bleeps and 8-bit blips; prefer the designs for film material.

## When to hit, when not to

- Sound accents events, it does not narrate motion: one visible action, one sound; drift and idle loops stay silent.
- Over a real track, at most one effect per cut, and about half the cuts get none. The beat is already the cut's sound.
- Budget for a 20-40 s film: one `riser`/`reverse`, one `impact` or `stamp` on the hero, one `subdrop` under the final reveal. A 90 s film takes about five structural hits.
- Under 1.5 effects per second; never three distinct effects within 150 ms. If two events share a frame, keep the bigger.
- Match the material on screen (`paper`, `shutter`, `step` on the right surface); avoid game bleeps unless it is a game.
- Silence is a tool: cut music and effects 0.15-0.4 s before the hero; a hit after a gap sounds louder than any gain.

## Sync

- Land the sound on the visual event frame, not the start of the tween. 1-2 frames early reads as anticipation; late reads as lag. Never late.
- Swells end on the event: `FM.sfx('riser', t, { dur: 1.2 })` with `t` at the title slam. Leave 60-100 ms of air between the end of a swell and the impact.
- Over a real track pass `FM.beat(n)` or `FM.downbeat(n)` as `t`.

## Motion to effect

| Motion on screen | Effect | Notes |
|---|---|---|
| Photo or note slapped down, stamp | `paper`, `stamp` | `ding` after a stamp for success |
| Small element appears | `pop` | `note` follows the scale; vary per item |
| Row, bar or list item in a stagger | `tick` | `pitch` 0.9-1.15, gain stepping down |
| Button press, cursor click | `click` | on the contact frame, pan to the cursor |
| Page scrolled with the wheel | `scroll` | `dur` equal to the scroll tween |
| Card or object lands | `thud` | `pitch` 0.8 heavy, 1.2 light |
| Slide, wipe, swipe past | `whoosh` | peaks at 50-60% of its length; `dur` 0.25-0.6 |
| Fast camera whip | `whip` | 0.2-0.25 s, brighter, no body |
| Hard cut on the beat | `hit` | for the cut, not the scene |
| Title slam, hero reveal | `impact` | once or twice per film, `riser` before |
| Build toward a reveal | `riser`, `reverse` | `dur` 0.8-1.4 s, ends on `t` |
| Heavy reveal, end card | `subdrop` | under `impact`; `dur` 1.4-2 s |
| Number counting up | `count` | `dur` equal to the counter tween |
| Typing in a field or terminal | `type` | `dur` equal to the typing tween |
| Underline, circle, pen stroke | `draw` | `dur` equal to the stroke |
| Success, reveal, sonic logo | `ding`, `chime` | tuned to the key |
| Highlight, glow | `sparkle` | soft; gain 0.5-0.7 |
| Screenshot | `shutter` | on the flash frame |
| Glitch cut, screen switch | `glitch` | `dur` exactly the glitch tween |

## Layering

- A convincing hit is 2-4 layers peaking together: a transient above 2 kHz, a body (80-800 Hz), a sub below 120 Hz, a tail. Built-ins combine these; for a larger moment stack two on the same `t`: `impact` plus `subdrop` at `gain: 0.8`.
- Give each layer its own band: two layers in 150-250 Hz turn to mud. Never three body sounds.
- Lead an impact with a `riser` or `whoosh`, never a second impact. A swipe into empty space gets no landing.

## Variation

- Repeated events must differ: alternate two variants (`pop`/`tick`, two kinds, two seeds) and step the gain down from 0.40 to 0.25 across the run; vary `pitch` 3-8% and `pan` with position.
- Never the same effect closer than 120 ms, except `type`, `count`, `step` and `scroll`, which carry their own rhythm.
- Keep one timbre family per film.

```js
['a','b','c','d'].forEach((id, i) =>
  tl.from('#chip-' + id, { y: 20, opacity: 0, duration: 0.3 },
    FM.sfx(i % 2 ? 'tick' : 'pop', 3 + i * 0.18, { pitch: 1 + i * 0.05, gain: 0.4 - i * 0.05, pan: -0.4 + i * 0.27 })));
```

## Panning

- Centre hits, risers and subs; pan only light, high effects (`click`, `pop`, `tick`, `sparkle`, `step`). `pan = (x / width - 0.5) * 1.2`, capped at +-0.7: hard pans collapse on a phone.

## Mix and levels

- The music bed is levelled to -18 LUFS alone, effects against it, the master normalised to -14 LUFS with a limiter. Change `gain` in 0.1-0.3 steps.
- Over a real track effects start -8 dB under it: `FM.music({ sfx: dB })`, -4 to -6 for a sparse track, -10 to -12 for a dense one. Big hits duck the music.
- Narration: `fm voice "<text>" --engine piper|openai|elevenlabs|cmd [--at s]` writes `assets/voice.wav` (48 kHz mono, -14 LUFS), `voice.json` and `<audio id="fm-voice">`; a user's file goes in the same tag. Keys only from `$OPENAI_API_KEY`, `$ELEVENLABS_API_KEY` (`$PIPER_MODEL` for piper); `--cmd "tts {text} -o {out}"` runs any program without a shell. `fm sound` ducks the music ~10 dB under the speech (word timings from `fm captions`, else the voice's own level), carves 1-4 kHz, bed ~12 LU under the voice. Keep hits off the words: in the pauses, or on a word's first frame.
- Output is high-passed at 30 Hz. One owner of the sub at a time; under a loud kick set `subdrop` gain to 0.6.
- Keep `sparkle`, `shutter`, `tick` (above 6 kHz) low: they vanish on laptops and sting on earbuds.
- Targets: -14 LUFS, true peak at or under -1 dBTP, no unplanned silence (`fm qa` measures).

## Ending

A score ends itself (music.md); the generator takes `FM.music({ ending: 'ring' | 'button' | 'stop' })`. Land a `chime` or `impact` on the logo, let the tail ring, keep the last 0.5 s clear of other effects.

## Before delivery

You cannot hear the film; check what can be measured and ask the user to listen.
1. Read the `fm sound` report: match each hit to a still of its frame (`fm still <dir> --at t`).
2. The `energy` line: the loudest stretches are the hero, the drop and the end card, not a stray whoosh.
3. No effect within 150 ms of another, none on a spoken word, every planned silence empty.
4. `fm qa`: -14 LUFS, true peak at or under -1 dBTP. Fix, re-render, re-measure.
5. In the report: audio measured (with numbers), not listened to; real track, written score or generator fallback.
