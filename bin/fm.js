#!/usr/bin/env node
// fm — the Frame Maxxing command line. Agents and people use the same commands.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FmError, openProject, readJson, readSource, readVariables, scan, setVariables, undo, writeSource, snapshot } from '../src/project.js';
import { claim, comments, pending, resolve as resolveComment, setStatus } from '../src/inbox.js';
import { findChrome, chromeVersion, NO_CHROME } from '../src/browser.js';
import { render } from '../src/render.js';

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = readJson(join(PKG, 'package.json')).version;

const HELP = `Frame Maxxing ${VERSION} — films made by your coding agent, edited by pointing at the frame.

  fm new <dir>                          start a project from the template
  fm studio [dir] [--lang en|es|zh]     live preview; click the frame to leave comments for the agent
  fm inbox [dir] [--wait] [--json]      list comments; --wait claims the next one and prints it
  fm look <id|--at sec> [dir]           the frame (and a close-up of the clicked spot) as PNGs
  fm done <id> [dir] --note "…"         mark a comment handled (reopen, cancel: same form)
  fm vars [dir] · fm set k=v… [dir]     list / change variable defaults
  fm scan [dir]                         JSON map of variables, objects and scenes
  fm undo [dir]                         restore the previous saved version
  fm check [dir] [--json] [--source]    before rendering: structure, determinism, motion, files, text, reading time, hook
  fm still <page|dir> [--at 0,2.5] [--scenes [s1,s2]] [--sheet]   PNG frames: at times, one per scene (4 across each scene named), tiled
  fm sound [dir] [--list] [--off] [--music <file>]   soundtrack from the score, track and FM.sfx hits
  fm sfx "<words>" [-o file] [--list] [--seed n] [--dur s] [--pitch st] [--kind k] | --zz "<ZzFX numbers>"   one sound effect, every take checked
  fm voice "<text>" [dir] [--engine piper|openai|elevenlabs|cmd] [--voice v] [--cmd "…{text}…{out}"] [--at s]   narration to assets/voice.wav; the music ducks under it
  fm captions [dir] [--words f | --text "…" [--wav f | --dur s --from s]] [--style box|pop|karaoke]   word-timed captions drawn in the film
  fm beats <file|dir> [--plot] [--bars] tempo, bars and sections of a track
  fm samples [build]                    the real-instrument pack (~55 MB, CC0/CC-BY): status or build
  fm render [dir] [--format mp4|mov|webm|gif] [--fps n] [--blur n] [--transparent] [--silent]   export to out/
  fm verify [dir] [--frames n] [--json]   determinism proof: sampled frames in order, shuffled, after a reload, in a 2nd browser
  fm qa [dir|video] [--sheet [fps]] [--loop] [--lufs -14] [--json]   measure a render: cuts vs plan, flashes, black, loudness, silences, beat grid, sound offset
  fm study <video> [-o dir] [--json]    learn a reference film's rhythm: cuts, shot lengths, energy, beat, colour moves, cut sheets
  fm cut silences|words|segments|fit <video> [-o out.mp4] [--preset tiktok|reels|shorts|youtube|x|linkedin] [--plan] [--json]
                                        edit real footage: drop silences (--min --pad --db), filler words (--words w.json --drop),
                                        ranges (--keep|--drop "0-3.2,5-9"), reframe (--aspect 9:16 --focus x,y | --blur-bg); writes an EDL + timemap
  fm doctor                             check Node, FFmpeg and Chrome

Agent guide: skill/SKILL.md · Renders on your own server, scheduled films, a ping when done: https://harness-maxxing.com`;

function parse(argv) {
  const flags = {}, pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('='), k = a.slice(2, eq < 0 ? undefined : eq);
      if (eq >= 0) flags[k] = a.slice(eq + 1); // --note=a=b keeps "a=b"
      else if (argv[i + 1] && !argv[i + 1].startsWith('--') && !/^-[a-z]$/.test(argv[i + 1])) flags[k] = argv[++i]; // --blur-bg -o x: a switch, not "-o"; --db -35 still a value
      else flags[k] = true;
    } else if (/^-[a-z]$/.test(a) && argv[i + 1] !== undefined) flags[a.slice(1)] = argv[++i];
    else pos.push(a);
  }
  return { flags, pos };
}

const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function copyTemplate(from, dir) {
  const target = resolve(dir);
  // a folder that already holds research or assets is fine; one that already holds a film is not
  if (existsSync(join(target, 'index.html'))) throw new FmError(`${target} already has an index.html — pick a new folder (fm never overwrites a project)`);
  cpSync(from, target, { recursive: true, force: false, errorOnExist: false, filter: (src) => !/[\\/](out|\.fm|snapshots|template\.json)([\\/]|$)/.test(src.slice(from.length)) });
  return target;
}

// What the agent needs to act on a comment without opening the studio.
function describe(project, c) {
  const { html } = readSource(project);
  const lines = html.split('\n');
  const hits = c.target ? lines.map((l, i) => [i + 1, l]).filter(([, l]) => l.includes(`data-fm-id="${c.target}"`) || l.includes(`data-fm-id='${c.target}'`) || new RegExp(`FM\\.region\\(\\s*["']${c.target}["']`).test(l)) : [];
  const s = scan(html);
  const at = c.t != null ? `${c.t.toFixed(2)}s` : 'no time';
  return [
    `COMMENT ${c.id}  (${at}${c.scene ? `, scene "${c.scene}"` : ''}${c.target ? `, on #${c.target}` : ''}${c.x != null ? `, at x=${Math.round(c.x)} y=${Math.round(c.y)} of ${s.width}×${s.height}` : ''})`,
    `  “${c.text}”`,
    ...(c.thread || []).map((m) => m.who === 'agent' ? `  you replied: ${m.text}` : `  user, reopening: “${m.text}”  ← this is what to fix now`),
    hits.length ? `\nSOURCE ${project.index}\n` + hits.map(([n, l]) => `  ${n}: ${l.trim().slice(0, 200)}`).join('\n') : `\nSOURCE ${project.index}`,
    c.element ? `\nELEMENT\n  ${c.element.replace(/\s+/g, ' ').slice(0, 400)}` : '',
    s.variables.length ? `\nVARIABLES\n` + s.variables.map((v) => `  ${v.id} = ${JSON.stringify(v.value)}`).join('\n') : '',
    s.scenes.length ? `\nSCENES  ${s.scenes.map((x) => x.id).join(' → ')}` : '',
    `\nLOOK  fm look ${c.id} ${project.root}   (saves the frame and a close-up of the clicked spot)`,
    `\nNEXT  Edit index.html to do exactly this (keep everything else). The studio reloads on save.`,
    `      Then: fm done ${c.id} --note "<one line on what changed>"   (from ${project.root})`,
  ].filter(Boolean).join('\n');
}

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  const { flags, pos } = parse(rest);

  switch (cmd) {
    case 'help': case '--help': case '-h': return out(HELP);
    case 'version': case '--version': case '-v': return out(VERSION);

    case 'new': {
      if (!pos[0]) throw new FmError('usage: fm new <dir>');
      const dir = copyTemplate(join(PKG, 'template'), pos[0]);
      cpSync(join(PKG, 'runtime', 'fm.js'), join(dir, 'vendor', 'fm.js'));
      return out(`created ${dir}\nnext: fm studio ${pos[0]}`);
    }

    case 'studio': return studio(pos[0] || '.', flags);

    case 'inbox': {
      const project = openProject(pos[0] || '.');
      if (!flags.wait) {
        const list = flags.all ? comments(project) : comments(project).filter((c) => c.status !== 'done' && c.status !== 'cancelled');
        if (flags.json) return out(list);
        if (!list.length) return out('inbox empty');
        return out(list.map((c) => `${c.id}  [${c.status}]  ${c.t != null ? c.t.toFixed(2) + 's  ' : ''}${c.target ? '#' + c.target + '  ' : ''}${c.text}`).join('\n'));
      }
      const deadline = flags.timeout ? Date.now() + Number(flags.timeout) * 1000 : Infinity;
      if (!flags.quiet) process.stderr.write(`waiting for comments on ${project.root} — open the studio and click the frame…\n`);
      for (;;) {
        const next = pending(project)[0];
        if (next) {
          snapshot(project, readSource(project).html, `before ${next.id}`); // undo returns to exactly this
          claim(project, next.id, flags.agent || 'agent');
          return out(flags.json ? next : describe(project, next));
        }
        if (Date.now() > deadline) { process.exitCode = 3; return out('no comments before timeout'); }
        await sleep(400);
      }
    }

    case 'look': {
      // pos[0] is a comment id or (with --at) the project dir
      const byComment = !flags.at;
      const project = openProject((byComment ? pos[1] : pos[0]) || '.');
      let t = Number(flags.at), x = null, y = null;
      if (byComment) {
        const c = comments(project).find((k) => k.id === pos[0]);
        if (!c) throw new FmError(`no comment ${pos[0]} — usage: fm look <comment-id> [dir]  or  fm look [dir] --at 2.5`);
        if (c.t == null) throw new FmError(`comment ${c.id} has no time`);
        ({ t, x, y } = c);
      }
      if (!Number.isFinite(t)) throw new FmError('need a time: --at <seconds>');
      const s = scan(readSource(project).html);
      const dir = join(project.om, 'look', `${byComment ? pos[0] : 't' + t.toFixed(2)}-${Date.now().toString(36)}`);
      mkdirSync(dir, { recursive: true });
      const { openFilm } = await import('../src/capture.js');
      const film = await openFilm(project.index, { video: 'seek' }); // one browser: the same seek path as the render
      const shots = [];
      try {
        await film.seek(t);
        writeFileSync(join(dir, 'frame.png'), await film.shot());
        shots.push(join(dir, 'frame.png'));
        if (x != null && s.width) {
          const w = Math.round(s.width / 4), h = Math.round(s.height / 4);
          const zx = Math.max(0, Math.min(s.width - w, Math.round(x - w / 2))), zy = Math.max(0, Math.min(s.height - h, Math.round(y - h / 2)));
          writeFileSync(join(dir, 'zoom.png'), await film.shot({ clip: { x: zx, y: zy, width: w, height: h, scale: 2 } }));
          shots.push(`${join(dir, 'zoom.png')}   (close-up ${w}×${h} at 2x around x=${Math.round(x)} y=${Math.round(y)})`);
        }
      } finally { await film.close(); }
      return out(`frame at ${t.toFixed(2)}s — open these images to see what the user saw:\n` + shots.map((p) => '  ' + p).join('\n'));
    }

    case 'done': {
      if (!pos[0]) throw new FmError('usage: fm done <comment-id> [dir] --note "…"');
      const project = openProject(pos[1] || '.');
      snapshot(project, readSource(project).html, `after ${pos[0]}`);
      resolveComment(project, pos[0], flags.note === true ? '' : flags.note || '');
      return out(`done ${pos[0]}`);
    }

    case 'reopen': case 'cancel': {
      const project = openProject(pos[1] || '.');
      setStatus(project, pos[0], cmd, flags.note || '');
      return out(`${cmd} ${pos[0]}`);
    }

    case 'vars': {
      const project = openProject(pos[0] || '.');
      const vars = readVariables(readSource(project).html);
      if (flags.json) return out(vars);
      return out(vars.length ? vars.map((v) => `${v.id.padEnd(18)} ${String(v.type).padEnd(7)} ${JSON.stringify(v.default)}   ${v.label || ''}`).join('\n') : 'no variables declared');
    }

    case 'set': {
      const pairs = pos.filter((p) => p.includes('='));
      const dir = pos.find((p) => !p.includes('=')) || '.';
      if (!pairs.length) throw new FmError('usage: fm set key=value [key=value…] [dir]');
      const project = openProject(dir);
      const { html, token } = readSource(project);
      const values = Object.fromEntries(pairs.map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));
      writeSource(project, setVariables(html, values), token, 'fm set ' + Object.keys(values).join(', '));
      return out(`set ${Object.keys(values).join(', ')}`);
    }

    case 'scan': return out(scan(readSource(openProject(pos[0] || '.')).html));

    case 'undo': {
      const r = undo(openProject(pos[0] || '.'));
      return out(`restored ${r.restored}`);
    }

    case 'render': {
      const project = openProject(pos[0] || '.');
      // rebuild the soundtrack from the first render browser's timeline, so a retimed film never exports stale sound
      const { hasSound, refreshRuntime, sound } = await import('../src/sound.js');
      const log = (l) => process.stderr.write(l + '\n');
      refreshRuntime(project, log); // before the browsers load the film: the page lent to the sound must run the current runtime
      let prepare = null;
      if (!flags.transparent && hasSound(readSource(project).html)) {
        prepare = async (page) => { let rewrote = false; log((await sound(project, { page, onWrite: () => { rewrote = true; } }, log)).split('\n')[0]); return rewrote; };
      } else if (!flags.transparent && !flags.silent) log('warning  no soundtrack — run `fm sound` first (or pass --silent if the film is meant to be silent)');
      process.stderr.write('rendering in your Chrome…\n');
      const file = await render(project, { prepare, video: flags.video === true ? undefined : flags.video, workers: flags.workers && Number(flags.workers), frameFormat: flags.frames === true ? undefined : flags.frames, tune: tuning(flags), allowPageErrors: !!flags['allow-page-errors'], format: flags.format, transparent: !!flags.transparent, blur: flags.blur === true ? true : flags.blur && Number(flags.blur), fps: flags.fps && Number(flags.fps), out: flags.out && resolve(flags.out), onLog: flags.verbose ? (l) => process.stderr.write(l + '\n') : () => {}, onNote: log, onWarn: (m) => process.stderr.write(`warning  ${m}\n`) });
      return out(file);
    }

    case 'check': {
      const { check, report } = await import('../src/check.js');
      const project = openProject(pos[0] || '.');
      const found = await check(project, { page: !flags.source, samples: flags.samples ? Number(flags.samples) : 24, ...(Number(flags['read-rate']) > 0 ? { readRate: Number(flags['read-rate']) } : {}), onLog: (l) => process.stderr.write(l + '\n') });
      if (found.some((f) => f.level === 'error')) process.exitCode = 1;
      return out(flags.json ? found : report(found, { root: project.root }));
    }

    case 'verify': {
      const { verify, report } = await import('../src/verify.js');
      const project = openProject(pos[0] || '.');
      const r = await verify(project, Number(flags.frames) > 0 ? { frames: Number(flags.frames) } : {});
      if (!r.ok) process.exitCode = 1;
      return out(flags.json ? r : report(r, { root: project.root }));
    }

    case 'qa': {
      // fm qa [dir|video] [--loop] [--lufs n]: checks the newest render of a project, or a given video file.
      const { qa, renderScenes, renderTracks, report, sheet, sheetReport } = await import('../src/qa.js');
      const { soundPlan } = await import('../src/sync.js');
      let file = pos[0] || '.', sheetDir = null, scenes = null, plan = null;
      if (!/\.(mp4|mov|webm|gif)$/i.test(file)) {
        const project = openProject(file), dir = join(project.root, 'out');
        sheetDir = join(project.om, 'sheets');
        const vids = existsSync(dir) ? readdirSync(dir).filter((n) => /\.(mp4|webm|mov|gif)$/i.test(n)).map((n) => join(dir, n)) : [];
        if (!vids.length) throw new FmError('nothing rendered yet — run `fm render` first, or pass a video file');
        file = vids.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
        scenes = renderScenes(project.om, file);
        plan = soundPlan(project.root, project.om, scenes, renderTracks(project.om, file));
      }
      const r = qa(resolve(file), { loop: !!flags.loop, scenes, audioPlan: plan, ...(flags.lufs != null && flags.lufs !== true ? { lufs: Number(flags.lufs) } : {}) });
      if (flags.sheet) {
        const s = sheet(resolve(file), sheetDir || join(dirname(resolve(file)), 'sheets'), { fps: Number(flags.sheet) > 0 && flags.sheet !== true ? Number(flags.sheet) : 4 });
        return out(flags.json ? { ...r, sheets: s.sheets } : `${report(r)}\n${sheetReport(s)}`);
      }
      return out(flags.json ? r : report(r));
    }

    case 'study': {
      if (!pos[0]) throw new FmError('usage: fm study <video> [-o dir] [--json]');
      const { study, studyReport } = await import('../src/study.js');
      const r = study(pos[0], { out: flags.o || flags.out || null });
      return out(flags.json ? r.result : studyReport(r));
    }
    case 'sound': {
      const { sound } = await import('../src/sound.js');
      return out(await sound(flags.list ? null : openProject(pos[0] || '.'), flags, (l) => process.stderr.write(l + '\n')));
    }
    case 'sfx': {
      const { sfxCommand } = await import('../src/sfx.js');
      return out(await sfxCommand(pos.join(' '), flags));
    }
    case 'voice': {
      const { voiceCommand } = await import('../src/voice.js');
      return out(await voiceCommand(pos[0], pos[1] || '.', flags));
    }
    case 'captions': {
      const { captionsCommand } = await import('../src/captions.js');
      return out(await captionsCommand(openProject(pos[0] || '.'), flags, (l) => process.stderr.write(l + '\n')));
    }
    case 'beats': {
      if (!pos[0]) throw new FmError('usage: fm beats <file|dir> [--plot [out.png]] [--at sec] [--json]');
      const { beats } = await import('../src/beats-report.js');
      return out(await beats(pos[0], flags));
    }
    case 'still': {
      const { still } = await import('../src/still.js');
      return out(await still(pos[0], { at: flags.at ?? null, out: flags.out || null, scenes: flags.scenes ?? null, sheet: !!flags.sheet }));
    }
    case 'samples': {
      const { loadPack, packDir, resetPack } = await import('../src/samples.js');
      if (pos[0] === 'build') {
        const { buildSamples } = await import('../src/samples-build.js');
        const r = await buildSamples({ only: pos.length > 1 ? pos.slice(1) : null, log: (l) => process.stderr.write(l + '\n') });
        resetPack();
        return out(r);
      }
      if (pos[0]) throw new FmError('usage: fm samples            show the installed pack\n       fm samples build [ids…]  download and build it (or rebuild some instruments)');
      const pack = loadPack();
      if (!pack) return out(`samples  none at ${packDir()} — music plays on synthesized instruments.\n         fm samples build   fetches the real-instrument pack once (piano, string sections, drum kits…)`);
      const ids = Object.keys(pack.instruments);
      return out(`samples  ${pack.dir}\n         ${ids.length} instruments: ${ids.join(' ')}\n         credits: ${pack.dir}/NOTICE.txt`);
    }
    case 'cut': {
      const { cut } = await import('../src/cut.js');
      return out(await cut(pos[0], pos[1], flags));
    }
    case 'doctor': return doctor();

    default: throw new FmError(`unknown command "${cmd}"\n\n${HELP}`);
  }
}

// Rendering knobs for measuring (not in --help): --shot png|jpeg  --paint 0|1|2  --chunk n  --preset x  --crf n
const tuning = (f) => ({ ...(f.shot && f.shot !== true ? { shotFormat: f.shot } : {}), ...(f.paint != null && f.paint !== true ? { paintWaits: Number(f.paint) } : {}), ...(f.chunk ? { chunk: Number(f.chunk) } : {}), ...(f.preset ? { preset: f.preset } : {}), ...(f.crf ? { crf: Number(f.crf) } : {}), ...(f.software ? { software: true } : {}) });

async function studio(dir, flags) {
  const { startStudio } = await import('../src/server.js');
  const project = openProject(dir);
  const port = Number(flags.port || 4848);
  let started;
  for (let p = port; p < port + 20 && !started; p++) {
    try { started = await startStudio(project, { port: p, lang: flags.lang }); }
    catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  if (!started) throw new FmError(`no free port from ${port}`);
  out(`studio  ${started.url}\nproject ${project.root}\n\nAgent loop: fm inbox ${dir === '.' ? '' : dir + ' '}--wait   (Ctrl-C to stop the studio)`);
  if (!flags['no-open']) openBrowser(started.url);
  await new Promise(() => {});
}

function doctor() {
  const report = [];
  const major = Number(process.versions.node.split('.')[0]);
  report.push([major >= 22, `Node ${process.versions.node}`, major >= 22 ? '' : 'need Node 22 or newer — https://nodejs.org']);
  const has = (bin) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore' }).status === 0;
  const hasFf = has('ffmpeg') && has('ffprobe');
  report.push([hasFf, 'FFmpeg + ffprobe (render, sound, qa)', 'brew install ffmpeg  /  apt install ffmpeg  /  winget install ffmpeg']);
  if (hasFf) {
    const enc = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout || '';
    const missing = ['libx264', 'prores_ks', 'libvpx-vp9', 'libopus'].filter((e) => !enc.includes(e));
    report.push([!missing.includes('libx264'), `encoders ${missing.length ? `missing ${missing.join(', ')}` : 'mp4 · mov · webm · gif'}`, missing.length ? 'mp4 needs libx264; mov needs prores_ks; webm needs libvpx-vp9 and libopus — a full FFmpeg build has them all' : '']);
  }
  const browser = findChrome();
  report.push([!!browser, browser ? `Chrome ${chromeVersion(browser) || ''} (${browser})` : 'Chrome (preview, render, stills, sound)', browser ? '' : NO_CHROME]);
  out(report.map(([ok, what, hint]) => `${ok ? '✓' : '✗'} ${what}${hint && !ok ? `  — ${hint}` : ''}`).join('\n'));
  if (report.some(([ok]) => !ok)) process.exitCode = 2;
  else out('\nReady. To render on your own server while your laptop sleeps: https://harness-maxxing.com');
}

main().catch((e) => { console.error(e instanceof FmError ? `fm: ${e.message}` : e); process.exitCode = 1; });
