import assert from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { readHistory, renderReport, summarize } from '../../scripts/analytics.js';

/** @param {Record<string, unknown>} overrides */
const run = (overrides) => ({
  at: '2026-10-27T09:00:00.000Z',
  source: 'mention',
  userId: 'U1',
  channelId: 'C1',
  tools: [],
  durationMs: 1000,
  costUsd: 0.1,
  usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheCreationTokens: 50 },
  isError: false,
  ...overrides,
});

const fixture = [
  run({ durationMs: 100, tools: ['Read', 'Grep'] }),
  run({ durationMs: 200, userId: 'U2', tools: ['Read'] }),
  run({ durationMs: 300, source: 'dm', costUsd: 0.2 }),
  run({ durationMs: 400, source: 'schedule', userId: '', channelId: 'C2', at: '2026-10-28T01:00:00.000Z' }),
  run({ durationMs: 500, at: '2026-10-28T23:00:00.000Z', isError: true, costUsd: null, usage: null, tools: ['Read'] }),
  run({ durationMs: 600, userId: 'U2', at: '2026-10-29T10:00:00.000Z', tools: ['Grep', 'Read'] }),
  run({ durationMs: 700, at: '2026-10-29T11:00:00.000Z' }),
  run({ durationMs: 800, at: '2026-10-29T12:00:00.000Z' }),
  run({ durationMs: 900, at: '2026-10-29T13:00:00.000Z' }),
  run({ durationMs: 1000, at: '2026-10-29T14:00:00.000Z' }),
];

describe('summarize', () => {
  const summary = summarize(fixture);

  it('counts runs and the error rate', () => {
    assert.strictEqual(summary.runs, 10);
    assert.strictEqual(summary.errors, 1);
    assert.strictEqual(summary.errorRate, 0.1);
  });

  it('counts runs and cost per UTC day, oldest first', () => {
    assert.deepStrictEqual(summary.byDay, [
      { key: '2026-10-27', runs: 3, costUsd: 0.4 },
      { key: '2026-10-28', runs: 2, costUsd: 0.1 },
      { key: '2026-10-29', runs: 5, costUsd: 0.5 },
    ]);
  });

  it('totals cost and tokens, treating a missing value as zero', () => {
    assert.strictEqual(summary.costUsd, 1);
    assert.deepStrictEqual(summary.tokens, { input: 900, output: 90, cacheRead: 9000, cacheCreation: 450 });
  });

  it('takes the nearest-rank p50 and p95 of the duration', () => {
    assert.deepStrictEqual(summary.durationMs, { p50: 500, p95: 1000 });
  });

  it('ranks sources, users, channels and tools by use', () => {
    assert.deepStrictEqual(summary.bySource[0], { key: 'mention', runs: 8, costUsd: 0.7 });
    assert.deepStrictEqual(
      summary.bySource.map((row) => row.key),
      ['mention', 'dm', 'schedule'],
    );
    assert.deepStrictEqual(summary.topUsers[0], { key: 'U1', runs: 7, costUsd: 0.7 });
    assert.deepStrictEqual(summary.topUsers[1], { key: 'U2', runs: 2, costUsd: 0.2 });
    assert.deepStrictEqual(summary.topChannels[0], { key: 'C1', runs: 9, costUsd: 0.9 });
    assert.deepStrictEqual(summary.topTools, [
      { key: 'Read', calls: 4 },
      { key: 'Grep', calls: 2 },
    ]);
  });

  it('is all zeros for no history', () => {
    const empty = summarize([]);
    assert.strictEqual(empty.runs, 0);
    assert.strictEqual(empty.errorRate, 0);
    assert.deepStrictEqual(empty.durationMs, { p50: 0, p95: 0 });
    assert.deepStrictEqual(empty.byDay, []);
  });
});

describe('readHistory', () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'analytics-test-'));
    writeFileSync(path.join(dir, '2026-10-27.jsonl'), `${JSON.stringify(run({ prompt: 'a' }))}\n`);
    writeFileSync(
      path.join(dir, '2026-10-28.jsonl'),
      `${JSON.stringify(run({ prompt: 'b' }))}\nnot json\n${JSON.stringify(run({ prompt: 'c' }))}\n`,
    );
    writeFileSync(path.join(dir, 'notes.txt'), 'ignored');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads every day file in date order and skips lines that are not JSON', () => {
    const { records, skipped } = readHistory(dir);
    assert.deepStrictEqual(
      records.map((r) => r.prompt),
      ['a', 'b', 'c'],
    );
    assert.strictEqual(skipped, 1);
  });

  it('keeps only days from --since on', () => {
    const { records } = readHistory(dir, '2026-10-28');
    assert.deepStrictEqual(
      records.map((r) => r.prompt),
      ['b', 'c'],
    );
  });

  it('treats a folder that does not exist as no history', () => {
    assert.deepStrictEqual(readHistory(path.join(dir, 'missing')), { records: [], skipped: 0 });
  });

  it('rejects a --since that is not a date', () => {
    assert.throws(() => readHistory(dir, 'yesterday'), /YYYY-MM-DD/);
  });
});

describe('renderReport', () => {
  it('prints each section the owner asked for', () => {
    const text = renderReport(summarize(fixture));
    for (const heading of [
      'Runs',
      'Per day',
      'Per source',
      'Top users',
      'Top channels',
      'Tokens',
      'Duration',
      'Top tools',
    ]) {
      assert.match(text, new RegExp(heading));
    }
    assert.match(text, /error rate\s+10\.0%/i);
    assert.match(text, /\$1\.00/);
  });
});
