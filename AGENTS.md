# AGENTS.md

Frame Maxxing makes videos in code: one HTML page per film, rendered to MP4 with music and sound effects, then measured.

- **Making or editing a film:** read `skill/SKILL.md` first and follow its workflow. Load `skill/references/*.md` only when SKILL.md's table points you there.
- **Install:** Node ≥ 22, FFmpeg, Chrome. `npm link` (or run `node bin/fm.js`), then `fm doctor`. Set `FM_CHROME` if Chrome is not found; pointed at a `chrome-headless-shell`, renders capture through BeginFrame (~1.5x faster, same pixels).
- **Core loop:** `fm new <dir>` → edit `<dir>/index.html` → `fm check` → `fm still --at …` → `fm sound` (narration: `fm voice`, then `fm captions`) → `fm verify` → `fm render` → `fm qa --sheet` → report. A reference film to learn from: `fm study <video>`. Real footage: `fm cut`.
- **Comments from a person:** `fm studio <dir>`, then `fm inbox <dir> --wait`, `fm look <id>`, edit, `fm done <id> --note "…"`.
- **Hard rules:** no `Math.random`/`Date` in films (use `FM.random(seed)`); animate transforms, not layout; show the real product; text readable; never claim what you did not measure.

Working on Frame Maxxing itself:

- Zero runtime dependencies. Code in `bin/`, `src/` (CLI), `runtime/` (page side), `studio/`, `template/`.
- Tests: `npm test` (`FM_CHROME=/path/to/chrome` for the browser tests, `FM_HEADLESS_SHELL=/path/to/chrome-headless-shell` for the BeginFrame one). `test/music.test.js` renders every ```abc block of `skill/references/music.md` and every `skill/references/worlds/*.abc`.
- `fm help` lists every command.
