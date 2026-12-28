import assert from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { runAgent } from '../../agent/agent.js';
import { isNoReply, NO_REPLY } from '../../agent/conversation.js';

/**
 * @param {string} source
 * @returns {Promise<string>} The system prompt a run from that source started the SDK with.
 */
async function systemPromptFor(source) {
  /** @type {string} */
  let systemPrompt = '';
  const query = ({ options }) => {
    systemPrompt = options.systemPrompt;
    return (async function* () {})();
  };
  const deps = { userId: 'U0000000001', channelId: 'C0000000001', threadTs: '1.1', messageTs: '1.1', source };
  await runAgent('hello', undefined, /** @type {any} */ (deps), /** @type {any} */ (query));
  return systemPrompt;
}

describe('isNoReply', () => {
  it('recognises the token whatever whitespace the model wraps it in', () => {
    assert.strictEqual(isNoReply(NO_REPLY), true);
    assert.strictEqual(isNoReply(`\n ${NO_REPLY} \n`), true);
  });

  it('stays silent when the model writes a note before the token, so the note never reaches Slack', () => {
    assert.strictEqual(isNoReply(`They asked a teammate, so I'll stay out.\n${NO_REPLY}`), true);
  });

  it('does not swallow a real answer that only mentions the token', () => {
    assert.strictEqual(isNoReply(`Reply with ${NO_REPLY} to stay quiet, then carry on.`), false);
    assert.strictEqual(isNoReply(''), false);
  });
});

describe('reply judgment in the system prompt', () => {
  let base;

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'reply-judgment-test-'));
    const file = path.join(base, 'config.json');
    writeFileSync(file, JSON.stringify({ workspacesDir: 'ws', profileDir: 'profile' }));
    process.env.AGENT_CONFIG = file;
  });

  afterEach(() => {
    delete process.env.AGENT_CONFIG;
    mock.restoreAll();
    rmSync(base, { recursive: true, force: true });
  });

  for (const source of ['mention', 'thread']) {
    it(`lets the agent stay silent when it is not addressed, for a ${source} run`, async () => {
      const prompt = await systemPromptFor(source);

      assert.match(prompt, /step back/);
      assert.ok(prompt.includes(`reply with exactly \`${NO_REPLY}\``));
      assert.doesNotMatch(prompt, /\{noReply\}/);
    });
  }

  for (const source of ['dm', 'command', 'followup', 'alert', 'schedule']) {
    it(`always answers a ${source} run, so it gets no silence instructions`, async () => {
      const prompt = await systemPromptFor(source);

      assert.ok(!prompt.includes(NO_REPLY));
    });
  }
});
