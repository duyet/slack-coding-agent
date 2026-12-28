import assert from 'node:assert';
import path from 'node:path';
import { describe, it } from 'node:test';

import { createProfile, DEFAULT_PROFILE_DIR, findSkill } from '../../agent/profile.js';
import { loadSchedules } from '../../agent/schedules.js';

const EXAMPLE = path.resolve(import.meta.dirname, '../../examples/profile');

describe('example profile', () => {
  it('adds instructions and keeps the default prompts it does not replace', () => {
    const profile = createProfile([DEFAULT_PROFILE_DIR, EXAMPLE]);
    assert.match(profile.text('prompts/instructions.md'), /ROUTING/);
    assert.ok(profile.text('prompts/system.md').length > 0);
  });

  it('has a skill under the name the guide gives for the command', () => {
    assert.match(findSkill([EXAMPLE], 'profile:release-notes')?.body ?? '', /New, Fixed and Other/);
  });

  it('has a schedule the bot can load', () => {
    const { schedules, errors } = loadSchedules([EXAMPLE]);
    assert.deepStrictEqual(errors, []);
    assert.deepStrictEqual(
      schedules.map(({ name }) => name),
      ['weekly-notes'],
    );
  });
});
