# Real footage: `fm cut`

Talking heads, screen recordings and phone clips are edited, not animated. `fm cut` does the four edits that make
raw footage watchable, in one ffmpeg pass each, and leaves a trail so captions and markers can follow.

| Command | What it removes or changes |
|---|---|
| `fm cut silences <video> [--min 0.4] [--pad 0.08] [--db -35]` | pauses: 10 ms RMS windows under `--db` dBFS; pauses shorter than `--min` s stay, speech keeps `--pad` s on each side |
| `fm cut words <video> --words w.json [--drop "um,uh,euh"]` | filler words and phrases from a word-timed transcript, with the pause after each |
| `fm cut segments <video> --keep "0-3.2,5.1-9"` (or `--drop`) | exact ranges, in seconds or `m:ss.s`; `100-` means to the end |
| `fm cut fit <video> --aspect 9:16 [--focus x,y \| --blur-bg]` | the frame: a crop around a point, or the whole picture on a blurred copy of itself |

Every subcommand takes:

- `-o out.mp4` (default `<name>.cut.mp4`, or `<name>.fit.mp4`, next to the source; never the source itself);
- `--preset tiktok|reels|shorts|youtube|x|linkedin`: size, fps and loudness from `src/cut-presets.json`, and a warning
  when the result is longer than the platform allows; `--size WxH`, `--aspect W:H`, `--lufs n` override;
- `--aspect`, `--focus`, `--blur-bg`, so a cut and a reframe happen in the same pass;
- `--plan` (or `--dry-run`): print the keep-list, the output length and size, write nothing;
- `--json`: the same as an object.

## Order of work

1. **Look first.** `fm cut silences <video> --plan`. Read the noise floor it prints: the threshold must sit between the
   room noise and the voice. A floor at -50 dBFS with `--db -35` is safe; a floor at -38 is not (raise to `--db -30`).
   Too much cut (words clipped, breath gone): lower `--db` or raise `--pad`. Too little: raise `--db` or lower `--min`.
2. **Fillers.** If a transcript with word times exists, `fm cut words` on the result of step 1 is cleaner than more
   aggressive silence settings. Remap the transcript first (below) or transcribe the cut file.
3. **Story edits.** `fm cut segments --keep` for the takes you want, in order of the source.
4. **Platform.** Last, `--preset` (or `fm cut fit`) on the final cut, so the crop is chosen once.
5. **Measure.** `fm qa <out.mp4> --sheet`: look at the sheets around every join (the EDL lists them), check loudness.

## Transcript shapes `--words` reads

- `[{ "w": "so", "s": 0.10, "e": 0.32 }, …]` (seconds);
- `{ "words": [{ "word": "so", "start": 0.10, "end": 0.32 }] }`;
- Whisper verbose JSON: `{ "segments": [{ "words": [{ "word", "start", "end" }] }] }`;
- whisper.cpp `-oj -ml 1`: `{ "transcription": [{ "text": " so", "offsets": { "from": 100, "to": 320 } }] }` (ms).

Matching ignores case, accents and punctuation; a phrase (`"you know"`) matches consecutive words. The default list
holds only sounds that are never words (`um, uh, erm, euh, heu, bah…`). Words that are sometimes meaning ("like",
"genre", "so", "actually") are opt-in: pass them in `--drop` after reading the transcript, and check the plan.
A filler is cut from its start to `--pad` (0.05 s) before the next word, so the rhythm closes up but never clips; fillers back to back ("so yeah, you know") go as one range, with no sliver of the second left between them.

## Joins

- Cut points snap to the source frame grid and the picture is trimmed by frame number, so picture and sound stay in step however many pieces there are.
- A variable-frame-rate source (screen recorder, phone) is put on a constant grid first: a held frame fills its time, and a video stream that stops before its sound holds its last frame to the end.
- Each join gets a 10 ms audio crossfade that borrows 5 ms of the removed sound on each side: no click, no drift.
- Pieces shorter than 40 ms are dropped; ranges less than 50 ms apart are merged.
- Jump cuts on a talking head are normal for shorts. For a calmer edit, keep more pause (`--min 0.7 --pad 0.12`), or
  cover a join with a B-roll page made in Frame Maxxing.

## Reframing

- `--focus x,y` is the point to keep centred, in fractions of the source (0,0 top-left; default 0.5,0.5). For a speaker
  on the left third of a 16:9 frame: `--focus 0.33,0.5`. The crop never leaves the picture.
- Without `--size`/`--preset`, a crop keeps the source's pixels (no upscaling); `--blur-bg` builds a frame whose long
  side equals the source's.
- Screen recordings: `--blur-bg`, since cropping cuts the interface. Faces: crop around the face.
- The focus is fixed for the whole clip. A speaker who moves: split with `segments`, fit each with its own focus.

## The trail: EDL and timemap

Beside `out.mp4` the render writes:

- `out.edl`: a CMX3600-style list, one event per kept piece (source in/out, record in/out), for an editor (Resolve,
  Premiere) to rebuild or refine the cut on the original media.
- `out.timemap.json`: `{ version, source, sourceDuration, duration, segments: [{ from, to, at }] }`; a piece of the
  source `from`-`to` starts at `at` in the output.

To move captions, markers or `FM.sfx` times made against the source:

```js
import { remap } from 'frame-maxxing/src/cut.js';
const map = JSON.parse(readFileSync('out.timemap.json', 'utf8'));
remap(12.4, map); // new time; a time inside a removed range lands on the join; past the end → null
```

A caption whose start and end remap to the same time was cut out: drop it.

## Errors

- `no audio stream`: `silences` and `words` listen to the sound; `segments` and `fit` work on mute video.
- `nothing left after cutting`: the threshold is above the voice; the message proposes a lower `--db`.
- `ffprobe not found`: install FFmpeg (`fm doctor`).

## Report

Give the source and output lengths, the seconds removed, the number of joins, the settings used and the noise floor,
the output path with its EDL and timemap. Say what you looked at (sheets around joins) and what you did not.
