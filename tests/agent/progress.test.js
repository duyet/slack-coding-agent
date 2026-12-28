import assert from 'node:assert';
import { describe, it, mock } from 'node:test';

import { createProfile, DEFAULT_PROFILE_DIR } from '../../agent/profile.js';
import { createProgressReporter } from '../../agent/progress.js';

describe('profile.progress', () => {
  const profile = createProfile([DEFAULT_PROFILE_DIR]);

  it('labels built-in tools by exact name', () => {
    assert.strictEqual(profile.progress('Bash'), 'Running a shell command');
  });

  it('uses the longest matching prefix and fills in the MCP server', () => {
    assert.strictEqual(profile.progress('mcp__agent-tools__coding_agent_read'), 'Checking coding agents');
    assert.strictEqual(profile.progress('mcp__db__query'), 'Querying db');
  });

  it('falls back to the default line', () => {
    assert.strictEqual(profile.progress('SomethingNew'), 'Working on it');
  });
});

describe('createProgressReporter', () => {
  it('sets the status at most once per interval', async () => {
    let time = 0;
    const setStatus = mock.fn(async () => {});
    const report = createProgressReporter({ setStatus, logger: { warn: mock.fn() }, now: () => time });
    report('one');
    time = 1000;
    report('two');
    time = 3000;
    report('three');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(
      setStatus.mock.calls.map((call) => call.arguments[0]),
      [{ status: 'one' }, { status: 'three' }],
    );
  });

  it('warns instead of failing the turn when Slack rejects the status', async () => {
    const logger = { warn: mock.fn() };
    const report = createProgressReporter({
      setStatus: async () => {
        throw new Error('ratelimited');
      },
      logger,
    });
    report('one');
    await new Promise((resolve) => setImmediate(resolve));
    assert.strictEqual(logger.warn.mock.callCount(), 1);
  });
});
