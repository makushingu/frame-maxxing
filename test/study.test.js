import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { study, studyReport } from '../src/study.js';

const ff = (...a) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]); assert.equal(r.status, 0, String(r.stderr)); };

test('study: hard cuts (not a one-frame flash), shot lengths, cuts on the beat, colours per section, cut sheets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-study-')), file = join(dir, 'ref.mp4');
  // four shots cut at 2, 3.5 and 6 s, on a 120 bpm click; a white flash at 1 s inside the first shot
  ff('-f', 'lavfi', '-i', "testsrc2=s=320x180:r=30:d=2,drawbox=c=white:t=fill:enable='eq(n,30)'", '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=30:d=1.5',
    '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=2.5', '-f', 'lavfi', '-i', 'color=c=navy:s=320x180:r=30:d=4',
    '-f', 'lavfi', '-i', "aevalsrc='0.8*if(lt(mod(t,0.5),0.01),sin(2*PI*1500*t),0)':s=48000:d=10",
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v]', '-map', '[v]', '-map', '4:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file);
  const r = study(file, { out: join(dir, 'st') }), x = r.result;
  assert.deepEqual(x.cuts, [2, 3.5, 6]);
  assert.deepEqual(x.shots.lengths, [2, 1.5, 2.5, 4]);
  assert.equal(x.shots.longest.at, 6);
  assert.ok(Math.abs(x.audio.bpm - 120) < 1, `bpm ${x.audio.bpm}`);
  assert.equal(x.audio.cutsOnBeat.cuts, 3);
  assert.equal(x.sections.length, 2);
  assert.ok(x.sections[0].palette.some((p) => /^#f[0-9a-f]0[0-9a-f]0[0-9a-f]$/.test(p.hex)), JSON.stringify(x.sections[0].palette)); // the red shot
  assert.ok(x.sections[1].palette[0].hex.startsWith('#0'), 'navy leads the second half');
  assert.equal(x.sheets.length, 1);
  assert.ok(existsSync(x.sheets[0].file));
  const md = readFileSync(join(r.dir, 'study.md'), 'utf8');
  assert.match(md, /Never copy its palette, its type or its layout/);
  assert.match(md, /\| 0:02\.0 \| cut/);
  assert.deepEqual(JSON.parse(readFileSync(join(r.dir, 'study.json'), 'utf8')).cuts, [2, 3.5, 6]);
  assert.match(studyReport(r), /3 of 3 cuts on a beat/);
  rmSync(dir, { recursive: true, force: true });
});
