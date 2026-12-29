// The lessons' texts against the board (js/server/lessons/README.md): every claim the board can prove holds, and every
// text that needs a claim has one. The claims only the engine can settle are scripts/check_guided_lines.js's.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { prepare } from '../../server/guided-lines.js';
import { LESSONS, loadLessons } from '../../server/lessons/index.js';
import FIXTURE from './fixture.js';
import { checkSet } from './texts.js';

for (const set of [...await Promise.all(LESSONS.map(loadLessons)), prepare('fixture', FIXTURE)]) {
  test(`what the texts say is proved: ${set.id}`, () => {
    const { problems } = checkSet(set);
    assert.equal(problems.map(p => `\n${p.where}: ${p.problem}\n    "${p.text}"`).join(''), '');
  });
}
