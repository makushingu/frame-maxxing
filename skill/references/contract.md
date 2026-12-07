# Contract

The page API. Read it before writing or editing `index.html`.

A project is a folder; `index.html` is the only source. Write HTML, CSS, SVG, Canvas or Three.js freely; the attributes below make it renderable, pickable and editable.

```
my-film/
  index.html      the film
  vendor/fm.js    runtime helpers (copied by fm new; fm sound refreshes it)
  assets/         images, video, fonts, music, sound.wav
  materials/      the real material you collected; materials.md lists each file and its source
  out/            renders (never overwritten)
  .fm/            history, inbox, stills, sheets: tool-maintained, safe to delete
```

## The root

- One element with `data-composition-id="film"`, `data-width="1920"`, `data-height="1080"` (9:16: `1080`×`1920`).
- One paused timeline: `window.__timelines['film'] = tl` (key = the composition id). The engine creates `window.__timelines`.
- The film lasts as long as the timeline unless the root sets `data-duration`. End with the hold: `tl.to({}, { duration: V.endHold })`.
- `data-fm-signature="on"` (or a corner: `bottom-right`, `top-left`…) on the root adds "Made with Frame Maxxing" for the last 1.2 s. Off by default.
- `FM.ready(promise)`: the engine waits for it before the first frame (fonts, a 3D scene loading).

## Variables

What a person may want to change without you: titles, numbers, colours, holds, data.

```html
<html data-composition-variables='[
  {"id":"title","type":"string","label":"Title","default":"Ship faster"},
  {"id":"accent","type":"color","label":"Accent","default":"#2563eb"},
  {"id":"endHold","type":"number","default":1.6,"min":0,"max":10,"step":0.1,"group":"Timing"}]'>
```

- Types: `string`, `number` (`min` `max` `step`), `color`, `boolean`, `enum` (`options`). `group` sorts them in the studio.
- `data-var-text="title"` sets an element's text; `data-var-src="logo"` its src.
- Every variable is a CSS custom property on the root: `var(--accent)`.
- `const V = FM.vars()` once, while building the timeline; values arrive typed.
- `data-fm-var="title"` on a container whose text a script splits (per-word animation) so the studio can still edit it.
- `fm set key=value` and the studio change only a variable's `default`; every other byte stays.

## What people can point at

- `data-fm-id="title"` on every element worth a comment. A click resolves to the smallest visible element with an id; the comment carries the id and its source line. Keep ids stable when the text changes.
- Canvas drawings: `FM.region('cat', (t) => t < 4 ? [x, y, w, h] : null, 'Cat')` (composition px, `null` when absent).

## Scenes

`tl.addLabel('scene:<id>', t)` marks each scene. The studio draws the scene strip, comments carry the scene, `!mark:<id>!` in a score lands on it, `fm qa` compares cuts against these labels. `tl.addLabel('cut:<id>', t)` marks a hard cut inside a scene. `fm render --blur` never blends a frame across either kind of label; `fm verify` samples either side of each.

## FM.timeline

`FM.timeline({ defaults: { ease: 'power3.out', duration: .6 } })`. Supported subset, nothing else:

| Call | Notes |
|---|---|
| `to(t, vars, pos)` | starts from the value the property holds at that time |
| `from(t, vars, pos)` | renders its start state immediately |
| `fromTo(t, from, to, pos)` | preferred: both ends written; renders its start immediately unless `immediateRender: false` |
| `set(t, vars, pos)` | zero-length |
| `call(fn, args, pos)` | fires when the playhead passes forwards |
| `add(label \| fn \| timeline, pos)` | nests another `FM.timeline()` at `pos` |
| `addLabel(name, pos)` | |
| `seek`, `time`, `progress`, `duration` | used by the engine |

- Targets: selector, element, NodeList/array, or a plain object (`{ v: 0 }` for counters).
- Properties: `x` `y` `xPercent` `yPercent` `rotation` `skewX` `skewY` `scale` `scaleX` `scaleY` (composed into one `transform`), `opacity`, `autoAlpha`, any CSS property (camelCase), CSS variables (`'--glow'`), colours (hex, rgb[a], hsl, names), `attr: { d, r, x }`, relative `'+=40'`.
- Positions: `2`, `'+=.5'` (after the end), `'-=.2'`, `'<'` / `'<.2'` (previous start), `'>'` / `'>-.1'` (previous end), `'label'`, `'label+=.3'`.
- Vars: `duration`, `ease`, `delay`, `stagger` (number or `{ each | amount, from: 'start' | 'center' | 'end' | index }`), `repeat` (finite; `-1` is refused), `yoyo`, `repeatDelay`, `immediateRender`, `onUpdate`, `onStart`, `onComplete`.
- Eases: `none`/`linear`, `power1`–`power4` (`quad` `cubic` `quart` `quint`), `sine`, `expo`, `circ`, `back(s)`, `elastic(a, p)`, `bounce`, each `.in` / `.out` / `.inOut`; `steps(n)`; a function; `FM.spring(bounce)` (0 = no overshoot, 0.1 subtle, 0.3 playful; duration = settle time).
- `FM.set(t, vars)`: initial states outside the timeline.

## Determinism

Renders, stills and the studio jump to a time; nothing plays up to it. Every frame must be a pure function of `t`.

- No `Math.random` (use `const rnd = FM.random(7)`), no `Date`/`performance.now`, no `requestAnimationFrame`, `setInterval`, CSS `transition`/`animation`. `fm check` flags them.
- Prefer `fromTo`. A `to` whose start comes from another tween is fine on the timeline, but `fm check` warns `history-dependent` when a jumped-to frame differs from a played one.
- Something that must not exist before its entrance: `fromTo` with `immediateRender: false`, or a `set` at that time.
- Counters: write the text in `onUpdate` from the tweened object (see template).
- Hide groups with `opacity`, not `visibility`.
- Positions ≥ 0.

## Helpers

- `FM.clock(tl, (t) => draw(t), duration, at?)`: drive a canvas/WebGL renderer from the timeline. `draw(t)` runs after every tween of that frame, so it may read the page.
- `FM.camera('#world', { width, height })`: one world, one camera. `cam.set({ fit: '#a', pad: 120 })`, `cam.to(tl, at, { fit | focus: [x, y], zoom, anchor, duration, ease })`, `cam.region(id)`. Zoom interpolates in log space.
- `FM.space('#world' | threeCamera, { fov })`: a 3D camera. Pose: `target` (`[x,y,z]` or `'#el'`), `distance`, `yaw`, `pitch`, `roll`, `fov`, `fit` + `pad`, `flat: true` (rest on the layout). `cam.set(pose)`, `cam.to(tl, at, { ...pose, duration, ease })`, `cam.attach(threeCamera)`. Layers need `preserve-3d` all the way down (no overflow, filter or opacity < 1 on the path).
- `FM.springValue(from, [{ at, to }], t, { bounce, settle })`: a spring for code that draws from `t`.
- `FM.sfx(name, at, { gain, pan, pitch, note, dur })`: a sound effect; returns `at`, so `tl.to('.card', {…}, FM.sfx('thud', 5.6))`. Names: `fm sound --list`. See sound.md.
- `FM.music({ src, start, bpm, sfx, duck, bed, marks, off })`: the music declaration (`fm sound --music <file>` writes it). Without `src`, an `fm-score` script is the music (music.md).
- `FM.beat(n)`, `FM.downbeat(n)`, `FM.drop(i)`, `FM.section(i)`: times on the music's grid, exact after `fm sound` has read the track: `tl.addLabel('scene:hero', FM.drop(0))`.
- `FM.cue('word', nth, 'start' | 'end')`, `FM.words()`: word timings from `<script type="application/json" id="fm-cues">` when the film has a narration file (`<audio id="fm-voice" src="assets/voice.wav">`, `fm voice` makes one).

## Captions

`fm captions` writes `captions.json` and one marked block before `</body>` (`<!-- fm:captions -->`: the `fm-cues` data and `FM.captions()`); rerun it rather than editing the block, `fm undo` reverts it.
- Timings: `--words words.json` (`[{ w, s, e }]`, `{ words: [{ word, start, end }] }`, Whisper or whisper.cpp JSON), the word times ElevenLabs returns (`fm voice --engine elevenlabs` stores them in `voice.json`: exact, used first), or `--text "…"` aligned on the speech of `--wav` (default: `voice.json` from `fm voice`, placed at its `--at`; an estimate, most words within 80 ms), or `--text "…" --dur s --from s` spread by word length (an estimate). Plain `fm captions --style …` restyles what is there.
- Cues: at most 5 words and 3 s, a break after punctuation or before a silence over 0.7 s; each stays 0.5 s after its last word unless the next comes.
- Styles: `box` (dark box, the spoken word in the accent), `pop` (outlined, words appear as spoken, the current one pops), `karaoke` (a fill sweeps each word). Words carry `.past` / `.now` / `.next` and `--p` (0-1 through the word): restyle `.fm-cap-<style> .now`. `--cap-accent` sets the colour.
- Placement: 9:16 at 90 % width above the bottom 20 % (the platform's buttons and caption bar), 16:9 at 80 % width, 8 % up. Called by hand, `FM.captions(tl?, { style, size, width, bottom, accent })` overrides them (px; width and bottom in %).
- Pace the voice for them: `fm check` warns on cues under 0.8 s, over 20 characters a second, or overlapping.

## Media

- `<video src="assets/clip.mp4" muted data-start="2" data-duration="4" data-media-start="1.5" data-playback-rate="1">`: the renderer shows the exact frame for each time. Keep `muted` unless its sound belongs in the film. SDR only.
- `<audio src="assets/sfx/whoosh.wav" data-start="2.4" data-volume="0.8">`: mixed into the render at `data-start`.
- Fonts: ship them. `@font-face` with a file in `assets/fonts/`; `fm check` warns on a family the film does not carry.
- Everything inside the project folder; nothing from the network at render time.

## Escape hatches for fm check

`data-layout-allow-overflow`, `data-layout-allow-overlap`, `data-layout-allow-occlusion` on an element (or ancestor) that is meant to bleed off frame, overlap or sit under something.

## The comment loop

1. The user presses C in `fm studio` and clicks the frame. The comment stores time, position, the element, the scene.
2. `fm inbox --wait` blocks, claims the next comment and prints it with the source lines and variables.
3. `fm look <id>`: the frame and a close-up of the clicked spot as PNGs. Look at them.
4. Edit `index.html` (or `fm set`): exactly what was asked, nothing else. The studio reloads.
5. `fm done <id> --note "one line on what changed"`. A reopened comment returns with its thread.
6. Every save is in `.fm/` history: `fm undo` steps back.
