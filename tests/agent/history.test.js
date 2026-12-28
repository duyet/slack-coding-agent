import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { runAgent } from '../../agent/agent.js';

/**
 * @param {unknown[]} messages
 * @param {Error} [failure]
 */
function sdkStream(messages, failure = undefined) {
  return (async function* () {
    yield* messages;
    if (failure) throw failure;
  })();
}

/** @param {unknown[]} content */
const assistant = (content, parent = null) => ({
  type: 'assistant',
  parent_tool_use_id: parent,
  message: { model: 'claude-test-1', content },
  session_id: 'S1',
});

/** @param {Record<string, unknown>} [overrides] */
const result = (overrides = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: 'Done.',
  session_id: 'S1',
  duration_ms: 1200,
  num_turns: 2,
  total_cost_usd: 0.0123,
  usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
  modelUsage: { 'claude-test-1': {} },
  ...overrides,
});

const deps = {
  userId: 'U1',
  channelId: 'C1',
  threadTs: '100.1',
  messageTs: '100.2',
  source: /** @type {const} */ ('mention'),
  fileNames: ['spec.pdf'],
};

describe('runAgent history', () => {
  let base;
  let historyDir;

  /** @param {Record<string, unknown>} [history] */
  function useConfig(history = undefined) {
    const file = path.join(base, 'config.json');
    writeFileSync(file, JSON.stringify({ workspacesDir: 'ws', profileDir: 'profile', history }));
    process.env.AGENT_CONFIG = file;
  }

  /** @returns {Record<string, any>[]} */
  function lines() {
    if (!existsSync(historyDir)) return [];
    return readdirSync(historyDir)
      .sort()
      .flatMap((name) =>
        readFileSync(path.join(historyDir, name), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      );
  }

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'history-test-'));
    historyDir = path.join(base, 'history');
    useConfig();
  });

  afterEach(() => {
    delete process.env.AGENT_CONFIG;
    mock.timers.reset();
    mock.restoreAll();
    rmSync(base, { recursive: true, force: true });
  });

  it('appends one line per run with what the owner needs to analyse usage', async () => {
    const before = Date.now();
    const query = () =>
      sdkStream([
        assistant([
          { type: 'text', text: 'Checking.' },
          { type: 'tool_use', name: 'Read' },
        ]),
        assistant([{ type: 'tool_use', name: 'mcp__agent-tools__render_chart' }], 'toolu_sub'),
        assistant([{ type: 'text', text: 'All good.' }]),
        result(),
      ]);

    const reply = await runAgent('is it up?', undefined, deps, /** @type {any} */ (query));

    assert.deepStrictEqual(reply, { responseText: 'Checking.\nAll good.', sessionId: 'S1' });
    const [record, ...rest] = lines();
    assert.strictEqual(rest.length, 0);
    assert.ok(Date.parse(record.at) >= before && Date.parse(record.at) <= Date.now());
    assert.deepStrictEqual(readdirSync(historyDir), [`${record.at.slice(0, 10)}.jsonl`]);
    assert.deepStrictEqual(
      { ...record, at: undefined, durationMs: undefined },
      {
        at: undefined,
        source: 'mention',
        userId: 'U1',
        channelId: 'C1',
        threadTs: '100.1',
        messageTs: '100.2',
        sessionId: 'S1',
        prompt: 'is it up?',
        response: 'Checking.\nAll good.',
        files: ['spec.pdf'],
        tools: ['Read', 'mcp__agent-tools__render_chart'],
        durationMs: undefined,
        numTurns: 2,
        costUsd: 0.0123,
        sessionCostUsd: 0.0123,
        usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheCreationTokens: 40 },
        model: 'claude-test-1',
        isError: false,
        error: null,
      },
    );
    assert.ok(Number.isFinite(record.durationMs) && record.durationMs >= 0);
  });

  it('records the cost of this run only when the session is resumed', async () => {
    const total = (usd) => () => sdkStream([result({ session_id: 'S2', total_cost_usd: usd })]);
    await runAgent('first', undefined, deps, /** @type {any} */ (total(0.01)));
    await runAgent('second', 'S2', deps, /** @type {any} */ (total(0.015)));

    assert.deepStrictEqual(
      lines().map((r) => [r.costUsd, r.sessionCostUsd]),
      [
        [0.01, 0.01],
        [0.005, 0.015],
      ],
    );
  });

  it('finds the earlier cost of a resumed session in the history after a restart', async () => {
    mkdirSync(historyDir);
    const earlier = JSON.stringify({ at: '2026-10-28T08:00:00.000Z', sessionId: 'S9', sessionCostUsd: 0.02 });
    writeFileSync(path.join(historyDir, '2026-10-28.jsonl'), `${earlier}\n`);
    const query = () => sdkStream([result({ session_id: 'S9', total_cost_usd: 0.03 })]);

    await runAgent('after restart', 'S9', deps, /** @type {any} */ (query));

    const record = lines().find((r) => r.prompt === 'after restart');
    assert.deepStrictEqual([record?.costUsd, record?.sessionCostUsd], [0.01, 0.03]);
  });

  it('leaves the cost of a run blank when the resumed session has no earlier record', async () => {
    const query = () => sdkStream([result({ session_id: 'S7', total_cost_usd: 0.03 })]);
    await runAgent('unknown past', 'S7', deps, /** @type {any} */ (query));
    assert.deepStrictEqual([lines()[0].costUsd, lines()[0].sessionCostUsd], [null, 0.03]);
  });

  it('keeps appending to the same day file', async () => {
    const query = () => sdkStream([assistant([{ type: 'text', text: 'ok' }]), result()]);
    await runAgent('one', undefined, { ...deps, source: 'dm' }, /** @type {any} */ (query));
    await runAgent('two', 'S1', { ...deps, source: 'thread' }, /** @type {any} */ (query));

    assert.deepStrictEqual(
      lines().map((r) => [r.source, r.prompt]),
      [
        ['dm', 'one'],
        ['thread', 'two'],
      ],
    );
    assert.strictEqual(readdirSync(historyDir).length, 1);
  });

  it('files a run under its UTC date', async () => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-29T23:59:59.500Z') });
    const query = () => sdkStream([result()]);
    await runAgent('late', undefined, deps, /** @type {any} */ (query));
    assert.deepStrictEqual(readdirSync(historyDir), ['2026-10-29.jsonl']);
  });

  it('records a run that threw, with the tools it used, and still throws', async () => {
    const query = () =>
      sdkStream(
        [
          assistant([
            { type: 'text', text: 'Starting.' },
            { type: 'tool_use', name: 'Grep' },
          ]),
        ],
        new Error('stream closed'),
      );

    await assert.rejects(runAgent('boom', undefined, deps, /** @type {any} */ (query)), /stream closed/);

    const [record] = lines();
    assert.strictEqual(record.isError, true);
    assert.strictEqual(record.error, 'stream closed');
    assert.deepStrictEqual(record.tools, ['Grep']);
    assert.strictEqual(record.response, 'Starting.');
    assert.strictEqual(record.sessionId, null);
    assert.deepStrictEqual([record.costUsd, record.sessionCostUsd], [null, null]);
    assert.strictEqual(record.prompt, 'boom');
  });

  it('records a run that ended on an error result as an error', async () => {
    const query = () => sdkStream([result({ subtype: 'error_max_turns', is_error: true, errors: [] })]);
    const reply = await runAgent('loop', undefined, deps, /** @type {any} */ (query));

    assert.strictEqual(reply.sessionId, 'S1');
    const [record] = lines();
    assert.strictEqual(record.isError, true);
    assert.strictEqual(record.error, 'error_max_turns');
    assert.strictEqual(record.numTurns, 2);
  });

  it('records the API error text when a successful result is flagged as an error', async () => {
    const query = () => sdkStream([result({ is_error: true, result: 'API Error: 529 overloaded' })]);
    await runAgent('hi', undefined, deps, /** @type {any} */ (query));
    assert.strictEqual(lines()[0].error, 'API Error: 529 overloaded');
  });

  it('writes nothing when history is disabled', async () => {
    useConfig({ enabled: false });
    const query = () => sdkStream([result()]);
    await runAgent('quiet', undefined, deps, /** @type {any} */ (query));
    assert.strictEqual(existsSync(historyDir), false);
  });

  it('writes to the configured folder', async () => {
    const custom = path.join(base, 'elsewhere', 'chats');
    useConfig({ dir: custom });
    const query = () => sdkStream([result()]);
    await runAgent('where', undefined, deps, /** @type {any} */ (query));
    assert.strictEqual(readdirSync(custom).length, 1);
    assert.strictEqual(existsSync(historyDir), false);
  });

  it('warns and still replies when the history cannot be written', async () => {
    writeFileSync(path.join(base, 'blocked'), 'a file, not a folder');
    useConfig({ dir: path.join(base, 'blocked', 'history') });
    const warn = mock.method(console, 'warn', () => {});
    const query = () => sdkStream([assistant([{ type: 'text', text: 'still here' }]), result()]);

    const reply = await runAgent('hi', undefined, deps, /** @type {any} */ (query));

    assert.strictEqual(reply.responseText, 'still here');
    assert.strictEqual(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0].arguments[0]), /history/i);
  });

  it('does not hide the original failure when the history cannot be written either', async () => {
    writeFileSync(path.join(base, 'blocked'), 'a file, not a folder');
    useConfig({ dir: path.join(base, 'blocked', 'history') });
    mock.method(console, 'warn', () => {});
    const query = () => sdkStream([], new Error('stream closed'));
    await assert.rejects(runAgent('hi', undefined, deps, /** @type {any} */ (query)), /stream closed/);
  });
});
