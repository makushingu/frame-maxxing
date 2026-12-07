import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NO_CHROME, chromeCandidates, chromeVersion, findChrome } from '../src/browser.js';

const fake = (name) => { const f = join(mkdtempSync(join(tmpdir(), 'fm-br-')), name); writeFileSync(f, '#!/bin/sh\necho "Fake Chrome 123.4.5.6"\n'); chmodSync(f, 0o755); return f; };

test('browser: FM_CHROME first, then installed apps in order; a missing FM_CHROME falls through', () => {
  const a = fake('a'), b = fake('b'), home = mkdtempSync(join(tmpdir(), 'fm-home-'));
  assert.equal(findChrome({ env: { FM_CHROME: a }, apps: [b], home }), a);
  assert.equal(findChrome({ env: {}, apps: ['/nope', b, a], home }), b);
  assert.equal(findChrome({ env: { FM_CHROME: '/nope' }, apps: [b], home }), b);
  assert.equal(findChrome({ env: {}, apps: ['/nope'], home }), null);
  assert.deepEqual(chromeCandidates({ env: { FM_CHROME: a }, apps: [b], home }).map((c) => c.source), ['FM_CHROME', 'installed']);
});

test('browser: only a browser that is already installed is used — nothing is downloaded, no other cache is borrowed', () => {
  const home = mkdtempSync(join(tmpdir(), 'fm-home-'));
  const dir = join(home, '.cache', 'hyperframes', 'chrome', 'chrome-headless-shell', 'mac_arm-1', 'chrome-headless-shell-mac-arm64');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'chrome-headless-shell'), '');
  assert.equal(findChrome({ env: { HOME: home }, apps: [] }), null);
  assert.match(NO_CHROME, /install Google Chrome/);
});

test('browser: version is read from --version', () => {
  assert.equal(chromeVersion(fake('v')), '123.4.5.6');
});
