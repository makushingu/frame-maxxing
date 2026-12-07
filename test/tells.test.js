import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAbc } from '../src/composer.js';
import { renderComposed } from '../src/composed.js';
import { tells } from '../src/tells.js';

const block = ['[CEG]4 [CEG]4 | [A,CE]4 [A,CE]4 | [F,A,C]4 [F,A,C]4 | [G,B,D]4 [G,B,D]4 |', 'cdec dedc | cdec dedc | cdec dedc | dedc d4 |',
  'C,,2 D,,2 C,,2 D,,2 | C,,2 D,,2 C,,2 D,,2 | C,,2 D,,2 C,,2 D,,2 | C,,2 D,,2 C,,2 D,,2 |'];
// a 12-bar loop pasted three times: one level, all voices from bar 1, a melody in a fifth, ending on the dominant
const robot = `X:1\nM:4/4\nL:1/8\nQ:1/4=240\nK:C\nV:CH inst=pad\n${block[0].repeat(3)}\nV:MEL inst=piano role=melody\n${block[1].repeat(3)}\nV:DR inst=drums kit=808\n${block[2].repeat(3)}\n`;

test('tells: a pasted loop at one level reads as machine-made; the example scores do not', () => {
  const found = tells(parseAbc(robot), robot).join('\n');
  for (const re of [/same level/, /drums DR: every hit at one level/, /repeat one 4-bar block/, /all 3 voices start in bar 1/, /melody MEL stays within 4 semitones/, /ends on G, not the home note C/]) assert.match(found, re);
  for (const f of ['signal', 'first-light', 'four-rooms']) {
    const text = readFileSync(new URL(`../skill/references/scores/${f}.abc`, import.meta.url), 'utf8');
    assert.deepEqual(tells(parseAbc(text), text), [], f);
  }
});

test('tells: they reach the fm sound report through the composed score', () => {
  const r = renderComposed(robot, { duration: 25 });
  assert.ok(r.report.tells.length >= 5, JSON.stringify(r.report.tells));
});
