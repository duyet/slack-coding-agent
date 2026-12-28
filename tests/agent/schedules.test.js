import assert from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { loadSchedules, parseCron, parseSchedule, startScheduler } from '../../agent/schedules.js';

describe('parseCron', () => {
  it('matches weekday mornings at 09:00 local time', () => {
    const due = parseCron('0 9 * * 1-5');
    assert.strictEqual(due(new Date(2026, 9, 27, 9, 0)), true);
    assert.strictEqual(due(new Date(2026, 9, 27, 9, 1)), false);
    assert.strictEqual(due(new Date(2026, 9, 25, 9, 0)), false);
  });

  it('supports steps and lists', () => {
    const due = parseCron('*/15 8,17 * * *');
    assert.strictEqual(due(new Date(2026, 0, 1, 17, 45)), true);
    assert.strictEqual(due(new Date(2026, 0, 1, 17, 50)), false);
  });

  it('rejects bad expressions instead of never firing', () => {
    assert.throws(() => parseCron('0 9 * *'), /5 fields/);
    assert.throws(() => parseCron('61 * * * *'), /Invalid cron field/);
  });
});

describe('schedule files', () => {
  let base;

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'schedules-test-'));
    mkdirSync(path.join(base, 'a', 'schedules'), { recursive: true });
    mkdirSync(path.join(base, 'b', 'schedules'), { recursive: true });
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('reads cron and channel from front matter and the prompt from the body', () => {
    const schedule = parseSchedule('daily', '---\ncron: "0 9 * * *"\nchannel: C123\n---\n\nWrite the report.\n');
    assert.deepStrictEqual(schedule, {
      name: 'daily',
      cron: '0 9 * * *',
      channel: 'C123',
      prompt: 'Write the report.',
    });
  });

  it('lets a later profile replace a schedule by name and reports broken files', () => {
    writeFileSync(path.join(base, 'a', 'schedules', 'daily.md'), '---\ncron: 0 9 * * *\nchannel: C1\n---\nold');
    writeFileSync(path.join(base, 'b', 'schedules', 'daily.md'), '---\ncron: 0 8 * * *\nchannel: C2\n---\nnew');
    writeFileSync(path.join(base, 'b', 'schedules', 'broken.md'), 'no front matter');
    const { schedules, errors } = loadSchedules([path.join(base, 'a'), path.join(base, 'b')]);
    assert.deepStrictEqual(
      schedules.map((s) => [s.name, s.channel, s.prompt]),
      [['daily', 'C2', 'new']],
    );
    assert.strictEqual(errors.length, 1);
  });
});

describe('startScheduler', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
  afterEach(() => mock.timers.reset());

  it('keeps ticking when the config cannot be read, so one bad edit does not crash the bot', () => {
    let calls = 0;
    /** @type {string[]} */
    const errors = [];
    const stop = startScheduler({
      dirs: () => {
        calls += 1;
        throw new Error('Unrecognized key: "spawn"');
      },
      run: async () => {},
      onError: (message) => errors.push(message),
    });
    mock.timers.tick(60_000);
    mock.timers.tick(60_000);
    stop();
    assert.strictEqual(calls, 2);
    assert.match(errors[0], /Unrecognized key/);
  });
});
