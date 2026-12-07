import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onRendered } from '../src/render.js';

const skip = process.platform === 'win32' && 'POSIX shell hook';

test('FM_ON_RENDER gets the film as environment variables, never in its command line', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-hook-'));
  const file = join(dir, 'a $(touch pwned) `touch pwned2`.mp4');
  writeFileSync(file, Buffer.alloc(2_500_000));
  const seen = join(dir, 'env.txt'), warns = [];
  onRendered(file, { root: dir, duration: 12.345, lufs: -14.1, onWarn: (m) => warns.push(m), command: `printf '%s\\n' "$FM_FILE" "$FM_PROJECT" "$FM_DURATION" "$FM_SUMMARY" > ${JSON.stringify(seen)}` });
  assert.deepEqual(warns, []);
  assert.deepEqual(readFileSync(seen, 'utf8').trim().split('\n'), [file, dir, '12.35', '2.5 MB, 12.3 s, -14.1 LUFS']);
  assert.ok(!existsSync(join(dir, 'pwned')) && !existsSync(join(process.cwd(), 'pwned')) && !existsSync(join(process.cwd(), 'pwned2')));
});

test('FM_ON_RENDER: a failing or hanging hook is a warning, no hook is nothing', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'fm-hook-'));
  const file = join(dir, 'film.mp4');
  writeFileSync(file, 'x');
  const warns = [];
  onRendered(file, { root: dir, duration: 1, onWarn: (m) => warns.push(m), command: 'echo nope >&2; exit 3' });
  onRendered(file, { root: dir, duration: 1, onWarn: (m) => warns.push(m), command: 'sleep 5', timeout: 300 });
  onRendered(file, { root: dir, duration: 1, onWarn: (m) => warns.push(m), command: '' });
  assert.equal(warns.length, 2, warns.join('\n'));
  assert.match(warns[0], /exited with 3: nope/);
  assert.match(warns[1], /still running after 0.3s/);
});
