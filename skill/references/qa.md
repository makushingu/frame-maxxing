# QA

Read before rendering (`fm check`, `fm verify`), after (`fm qa`), and for the delivery report.

## 1. `fm check` — before rendering

Codes are warnings unless marked **Error** (blocks the render). Fix warnings or report them as compromises. Text checks run on ~24 sampled frames plus every scene start and start+0.3 s.

| Group | Code | Fix |
|---|---|---|
| Structure | `several-compositions`, `no-root`, `root-size` | **Error.** One `index.html` with `data-composition-id`, `data-width`, `data-height`; drafts in a subfolder |
| | `variables`, `unknown-variable` | **Error.** Each variable has an id and type; every `data-var-*` names one |
| | `script-syntax`, `page-error` | **Error.** The message gives the line |
| | `duplicate-id` | **Error.** Unique ids |
| | `timeline-id` | Register `window.__timelines["<root id>"]` |
| | `cut-off` | Timeline over `data-duration`: raise it |
| | `scene-after-end` | `scene:` label at/past the end: move it |
| Determinism | `random` | `FM.random(seed)` |
| | `clock` | No `Date.now`, `new Date`, `performance.now`: use timeline time |
| | `raf`, `interval` | Canvas via `FM.clock(tl, draw, duration)` |
| | `infinite-repeat` | A fixed count, never `repeat: -1` |
| | `css-transition` | Tween it on the timeline |
| | `history-dependent` | Frame jumped to ≠ frame played to (>0.5 grey levels): a tween starts from another tween, or a callback keeps state. Explicit `fromTo`; stateless callbacks |
| Motion | `layout-motion` | **Error** (width/height: warning). Animate x, y, scale, not layout |
| Files / material | `missing-file`, `outside-project` | **Error.** Copy into `assets/`, relative paths |
| | `video-src` | **Error.** Every `<video>` needs a src |
| | `hdr-video`, `video-unreadable` | **Error.** Convert to SDR bt709; re-export |
| | `video-sound` | `muted`; sound belongs to the mix |
| | `font-not-shipped` | `@font-face` with a file in `assets/fonts/` |
| | `placeholder` | Real product images and text, or openly licensed with source in `materials.md` |
| | `no-real-material`, `only-logo` | Real captures, logo files, media in `materials/`; rebuild UI only over a capture |
| | `no-materials-list` | Write `materials.md`: each piece and its source |
| Text on frames | `text-cut` | Off the frame: resize, wrap, move |
| | `text-clipped` | Parent box clips it: enlarge the box |
| | `text-covered` | Something on top: reorder or move |
| | `text-overlap` | Two texts share >20% of the smaller box: separate in space or time |
| | `low-contrast` | Below 4.5:1 (large text 3:1): darken or lighten one side |
| | `blank-frame` | First or last frame one flat colour: start in motion, end on the brand |
| | `signature-covers` | Keep one end-frame corner clear, or pin `data-fm-signature="<corner>"` (`off` disables) |
| | reading time | Each text held long enough to read: lengthen the hold or cut words (captions: next row) |
| Captions | `caption-short`, `caption-fast`, `caption-overlap` | Cues ≥ 0.8 s, ≤ 20 chars/s (17 comfortable), one at a time: fewer words per cue, slower voice |
| | 3-second hook | Something meaningful moves by 3 s: open on the subject |
| Music sync | `music-missing` | **Error.** Put the track in `assets/music/` |
| | `music-beats` | No beat map yet: run `fm sound` |
| | `music-pulse` | No clear pulse: cut on `FM.section(i)`, not beats |
| | `cut-off-beat` | Scene cuts off the beat: place them on `FM.beat(n)` / `FM.downbeat(n)` |
| | `stale-sound` | Soundtrack length ≠ film by >0.1 s: run `fm sound` |

Escape hatches (deliberate layouts only, report each): `data-layout-allow-overflow`, `-overlap`, `-occlusion` on the element or an ancestor.

## 2. `fm verify` — every frame a function of time

`fm verify [dir] [--frames n]`: n frames (default 12) plus either side of each cut, rendered in order, shuffled, after a reload and in a second browser, must match (±2 levels). Else exit 1, with each frame's time, max and mean delta, and pictures in `.fm/verify/` (in order, the pass, the diff).

Shuffled fails: a frame depends on the one before (a `to` from another tween, a stateful callback). Reload or second browser fails: `Math.random`, the clock, an image or font still loading, drawing outside `FM.clock`.

`fm render` keeps ~10 s segments (SHA-256 each) in `.fm/render/<key>/` until delivery: re-run after a kill redoes only missing or damaged ones. A browser stuck 60 s or crashed is restarted, its frames retried twice, then the render fails naming the frame.

`FM_ON_RENDER=<command>` runs after each render with `FM_FILE`, `FM_PROJECT`, `FM_DURATION`, `FM_SUMMARY` in its environment; failing only warns.

## 3. `fm qa` — after rendering

`fm qa <dir|video> --sheet` (`--loop` for loops) decodes at 96×54 gray.

| Measure | Threshold | Do |
|---|---|---|
| Single-frame pops | frame jumps >6 from both neighbours which are alike | `fm look --at <s>`: an element a frame early, or a `fromTo` start shown |
| Dead time | ≥1 s with frame difference <0.25 (error above 2 s) | Fine for a reading hold or end card, else add motion |
| Hard cuts | jump >14 and >4× local motion | Info; average shot = duration / (cuts+1) |
| Motion per second | per-second means; contrast (sd/mean) <0.35 | Too even: add fast and slow moments |
| Flat opening | films ≥6 s: strongest of first 5 s <1.5, or still ≥1.5 s there | Open on a big move |
| Empty frame 0 | <3% pixels away from median grey and <1.2% edges | Open on the subject |
| Flat film | films ≥6 s: mean motion <0.6 and <3 cuts per minute | Cut, change scale, add a burst |
| Loop seam | first vs last frame diff ≥1.5 | Match last frame to first |
| Loudness | integrated -14 LUFS, true peak ≤ -1 dBTP | Gain or limiter ([sound.md](sound.md)) |
| Flashes | no more than 3 per second or large-area luminance flips | Soften strobes, slow flips |
| Black / frozen frames | any unplanned | Fix it |
| Silence | unplanned silence | Check the mix; planned silence is truly silent |
| Render vs plan cuts | video cuts match `scene:` labels | Retime the label or the edit, re-render |
| Beat grid | least-squares grid through the onsets; planned hits (`FM.sfx`, scene cuts) within 3 frames of a beat; drift: a 4 s window over a frame off | Hits on `FM.beat(n)`; drift = bent score or wandering track: cut on its real beats |
| Sound vs plan | cross-correlated with `assets/sound.wav`: over half a frame late | Re-render. AAC priming (~1024 samples, 1.3 frames at 60 fps) is reported; the mp4 edit list hides it |

Copy the exact lines into the report.

## 4. Looking yourself

Numbers find breakage, not badness.

1. **Key frames:** `fm still <dir> --at 0,<mid>,<end>`, 0.3 s after each scene start, the last 0.5 s; `fm look <comment-id>` for a comment.
2. **Every cut**, before and after: half-built states, overlaps.
3. **Contact sheet:** `fm qa --sheet [fps]` (4 fps, 6×6 tiles): identical neighbours (dead), repeated layouts (slides), a tile caught half-way.
4. **Phone size** (~360 px wide) and **full resolution** (scale, fine type).

**Critique pass with fresh eyes**, as a stranger who never saw your notes:

- Frame 0 hooks and works as a poster? Every text readable at phone size, long enough?
- Product real (captures, logo file), not drawn? Each move has a purpose?
- Energy contour (slow, build, peak, release), not one speed?
- Hits on reveals, silence before the payoff?
- End holds long enough? Brand consistent (palette, type, logo, voice)?
- Template residue ("Acme", lorem, debug labels)?

Score each scene 1-5 (hook, clarity, motion, polish); fix all under 4, lowest first.

**Fix and re-measure** one class of problem at a time (`fm check`, render, `fm qa`, the touched frames) until numbers pass and the critique is closed. Craft fixes: [direction.md](direction.md).

## 5. Rule: measure, never claim unmeasured

Every claim cites a command output: loudness the LUFS line, "no pops" the `fm qa` line, "readable on a phone" the stills viewed. Unmeasured goes under "Not checked".

## 6. Delivery report

```
# Delivery: <film title>

File:      <absolute path to the mp4>
Length:    <s>   Size: <MB>   <w>×<h> @ <fps> fps
Scenes:    <n>

Measured
- fm check: <N errors, N warnings> — <remaining warnings and why accepted>
- fm verify: <deterministic, or the frames that differ and why>
- fm qa: <each line: pops, stills, cuts, motion, opening, frame 0, loop>
- Loudness: <integrated LUFS, true peak dBTP>
- Flashes / black / frozen / silence: <result>
- Render vs plan cuts; beat grid and sound offset: <result>
- Looked at: <stills and sheets, with paths>; critique scores <per scene>

Not checked
- <e.g. playback on a real phone>

Known compromises
- <synthesized music, layout escapes, rebuilt UI, warnings left>

Next steps
- Studio: <link>
```

