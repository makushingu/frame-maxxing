# Third-party notices

Frame Maxxing is MIT-licensed (see LICENSE). It is built on code and ideas from the three MIT-licensed projects below. Each one's copyright notice and the MIT permission notice (identical for all three, reproduced once at the end) apply to the parts derived from it.

## huashu-motion

    Copyright (c) 2026 Huashu

Derived parts: the render engine and page runtime (`runtime/engine.js`, `runtime/player.js`, the camera and helper parts of `runtime/fm.js`), the renderer and capture pipeline (`src/render.js`, `src/capture.js`, `src/cdp.js`, `src/frames.js`, `src/browser.js`, `src/still.js`), the studio and comment inbox (`studio/`, `src/server.js`, `src/inbox.js`, `src/project.js`), the page and render checks (`src/check.js`, `src/qa.js`), the music and sound engine (`src/score.js`, `src/composer.js`, `src/composed.js`, `src/arrange.js`, `src/beats.js`, `src/beats-report.js`, `src/track.js`, `src/sound.js`, `src/dsp.js`, `src/fx.js`, `src/audio.js`, `src/soundprint.js`, `src/samples.js`, `src/samples-build.js`), the template, the example scores and grooves in `skill/references/scores/` and `skill/references/worlds/`, and ideas in `skill/`.

## video-director

    Copyright (c) 2026 win4r

Derived parts: the gated workflow, the treatment and delivery report, and the quality method in `skill/` (SKILL.md, references/direction.md, references/qa.md); the loudness, flash, black and frozen frame, silence and planned-cut measurements of `fm qa`, and the reading-time and 3-second hook checks of `fm check`.

## earshot

    Copyright (c) 2026 Leon Lin

Derived parts: the designed sound effects of `fm sfx` and their checks, and the sound-effect placement and mixing guidance in `skill/references/sound.md`.

## Ideas, no code

These features were written from scratch for Frame Maxxing; no code or text was copied. Thanks to the projects whose ideas or formats they follow:

- Word-timed captions and narration (`fm captions`, `fm voice`): hyperframes (Apache-2.0), captions-cli (MIT).
- Footage editing (`fm cut`): ffmpeg-skill by kajisho5 (MIT).
- Reference study (`fm study`): openmotion (Apache-2.0).
- Determinism proof and resumable render (`fm verify`, render segments): Multiplane (Apache-2.0).
- Direction rules in `skill/references/direction.md`: video-shotcraft (Apache-2.0), brag (MIT), bang-motion (MIT), LottieFiles motion-design guidance.
- Machine tells in music and the beat-grid check: music-composition-skills by jtydhr88 (MIT).
- Foley families of `fm sfx`: bfxr2 (MIT). `fm sfx --zz` reads the parameter format of ZzFX by Frank Force (MIT), with its own synthesis code.

## MIT permission notice

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Optional sample pack

`fm samples build` downloads instrument recordings to `~/.cache/frame-maxxing/` on the user's machine; they are not part of this repository. Sources, pinned by commit in `src/samples-build.js`:

| Source | License |
|---|---|
| Versilian Studios / Sam Gossner: VSCO 2 Community Edition | CC0 1.0 |
| Versilian Studios: Versilian Community Sample Library | CC0 1.0 |
| Karoryfer Samples: aliexpress erhu, body percussion, Unruly Drums, Big Rusty Drums | CC0 1.0 |
| FreePats: Synthesizer Percussion (Roberto, zenvoid.org), Spanish Classical Guitar, Finger Bass YR (Andrea Biasior) | CC0 1.0 |
| Salamander Grand Piano V3 by Alexander Holm | CC BY 3.0 |
| Electric piano (Wurlitzer) samples by Greg Sullivan, http://www.sullivang.net/ | CC BY 3.0 |

The two CC BY 3.0 sets are trimmed, resampled and re-encoded by the build; their authors must be credited wherever the pack is redistributed. The build writes these credits to `NOTICE.txt` in the pack folder. Versilian Studios asks for credit and that the samples are not sold on their own.
