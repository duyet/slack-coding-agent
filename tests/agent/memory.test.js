import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { runAgent } from '../../agent/agent.js';

const ALICE = 'U0000000001';
const BOB = 'U0000000002';
const OWNER = 'U0000000009';

describe('runAgent long-term memory', () => {
  let base;
  let memoryDir;
  /** @type {Client[]} */
  let clients;

  /** @param {Record<string, unknown>} [overrides] */
  function useConfig(overrides = {}) {
    const file = path.join(base, 'config.json');
    writeFileSync(file, JSON.stringify({ workspacesDir: 'ws', profileDir: 'profile', owners: [OWNER], ...overrides }));
    process.env.AGENT_CONFIG = file;
  }

  /**
   * @param {string} file
   * @param {string} content
   */
  function seed(file, content) {
    const target = path.join(memoryDir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  /** @param {string} file */
  const saved = (file) => readFileSync(path.join(memoryDir, file), 'utf8');

  /**
   * @param {Record<string, unknown>} [overrides]
   * @returns {Promise<{ systemPrompt: string, allowedTools: string[], call: (name: string, args: Record<string, unknown>) => Promise<string> }>}
   */
  async function start(overrides = {}) {
    let options;
    const query = (/** @type {any} */ args) => {
      options = args.options;
      return (async function* () {})();
    };
    const deps = { userId: ALICE, channelId: 'C0000000001', threadTs: '1.1', messageTs: '1.2', source: 'mention' };
    await runAgent('hello', undefined, /** @type {any} */ ({ ...deps, ...overrides }), /** @type {any} */ (query));
    /** @type {Promise<Client> | undefined} */
    let connected;
    const connect = async () => {
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
      await options.mcpServers['agent-tools'].instance.connect(serverSide);
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(clientSide);
      clients.push(client);
      return client;
    };
    return {
      systemPrompt: options.systemPrompt,
      allowedTools: options.allowedTools,
      async call(name, args) {
        connected ??= connect();
        const client = await connected;
        const reply = /** @type {any} */ (await client.callTool({ name, arguments: args }));
        return reply.content[0].text;
      },
    };
  }

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'memory-test-'));
    memoryDir = path.join(base, 'memory');
    clients = [];
    useConfig();
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-29T10:00:00Z') });
  });

  afterEach(async () => {
    await Promise.all(clients.map((client) => client.close()));
    delete process.env.AGENT_CONFIG;
    mock.timers.reset();
    mock.restoreAll();
    rmSync(base, { recursive: true, force: true });
  });

  describe('recall', () => {
    it('puts team memories and the requester own memories in the system prompt, not another user', async () => {
      seed('team.md', '- Deploys go out on Tuesdays (2026-10-01, <@U0000000009>)\n');
      seed(`users/${ALICE}.md`, '- Prefers short answers (2026-10-02, <@U0000000001>)\n');
      seed(`users/${BOB}.md`, '- Likes long essays (2026-10-03, <@U0000000002>)\n');

      const { systemPrompt } = await start();

      assert.match(systemPrompt, /Deploys go out on Tuesdays/);
      assert.match(systemPrompt, /Prefers short answers/);
      assert.doesNotMatch(systemPrompt, /Likes long essays/);
    });

    it('still explains the memory tools when nothing is saved yet', async () => {
      const { systemPrompt, allowedTools } = await start();

      assert.match(systemPrompt, /long-term memory/i);
      assert.ok(allowedTools.includes('remember'));
      assert.ok(allowedTools.includes('forget'));
    });

    it('gives a run with no user only the team memories', async () => {
      seed('team.md', '- Deploys go out on Tuesdays (2026-10-01)\n');
      seed(`users/${ALICE}.md`, '- Prefers short answers (2026-10-02)\n');

      const { systemPrompt } = await start({ userId: '' });

      assert.match(systemPrompt, /Deploys go out on Tuesdays/);
      assert.doesNotMatch(systemPrompt, /Prefers short answers/);
    });

    it('adds no block and no tools when memory is off', async () => {
      useConfig({ memory: { enabled: false } });
      seed('team.md', '- Deploys go out on Tuesdays (2026-10-01)\n');

      const { systemPrompt, allowedTools } = await start();

      assert.doesNotMatch(systemPrompt, /long-term memory/i);
      assert.doesNotMatch(systemPrompt, /Deploys go out on Tuesdays/);
      assert.ok(!allowedTools.includes('remember'));
      assert.ok(!allowedTools.includes('forget'));
    });
  });

  describe('remember', () => {
    it('appends a line with the date and who saved it to the requester file', async () => {
      const agent = await start();

      await agent.call('remember', { scope: 'me', text: 'Prefers short answers' });

      assert.strictEqual(saved(`users/${ALICE}.md`), '- Prefers short answers (2026-10-29, <@U0000000001>)\n');
    });

    it('keeps one line when the same memory is saved twice', async () => {
      const agent = await start();

      await agent.call('remember', { scope: 'me', text: 'Prefers short answers' });
      await agent.call('remember', { scope: 'me', text: '  prefers   short answers ' });

      assert.strictEqual(saved(`users/${ALICE}.md`).trim().split('\n').length, 1);
    });

    it('collapses a multi-line memory into one line', async () => {
      const agent = await start();

      await agent.call('remember', { scope: 'me', text: 'Uses tabs\nnot spaces' });

      assert.strictEqual(saved(`users/${ALICE}.md`), '- Uses tabs not spaces (2026-10-29, <@U0000000001>)\n');
    });

    it('rejects empty and overlong text without writing', async () => {
      const agent = await start();

      await agent.call('remember', { scope: 'me', text: '   ' });
      await agent.call('remember', { scope: 'me', text: 'x'.repeat(501) });

      assert.ok(!existsSync(path.join(memoryDir, 'users', `${ALICE}.md`)));
    });

    it('lets an owner write team memory', async () => {
      const agent = await start({ userId: OWNER });

      await agent.call('remember', { scope: 'team', text: 'Deploys go out on Tuesdays' });

      assert.strictEqual(saved('team.md'), '- Deploys go out on Tuesdays (2026-10-29, <@U0000000009>)\n');
    });

    it('lets a run the app started as an owner write team memory', async () => {
      const agent = await start({ userId: '', trusted: true });

      await agent.call('remember', { scope: 'team', text: 'Deploys go out on Tuesdays' });

      assert.strictEqual(saved('team.md'), '- Deploys go out on Tuesdays (2026-10-29)\n');
    });

    it('refuses team memory from a non-owner and says so', async () => {
      const agent = await start();

      const reply = await agent.call('remember', { scope: 'team', text: 'Deploys go out on Tuesdays' });

      assert.ok(!existsSync(path.join(memoryDir, 'team.md')));
      assert.match(reply, /owner/i);
    });

    it('refuses a write that would pass maxBytes and tells the agent to forget something first', async () => {
      useConfig({ memory: { maxBytes: 100 } });
      const agent = await start();

      await agent.call('remember', { scope: 'me', text: 'First fact' });
      const reply = await agent.call('remember', { scope: 'me', text: 'x'.repeat(100) });

      assert.strictEqual(saved(`users/${ALICE}.md`), '- First fact (2026-10-29, <@U0000000001>)\n');
      assert.match(reply, /forget/i);
    });

    it('keeps both lines when two runs remember into the same file at once', async () => {
      const first = await start({ userId: OWNER });
      const second = await start({ userId: OWNER, threadTs: '2.1' });

      await Promise.all([
        ...Array.from({ length: 10 }, (_, i) => first.call('remember', { scope: 'team', text: `fact a${i}` })),
        ...Array.from({ length: 10 }, (_, i) => second.call('remember', { scope: 'team', text: `fact b${i}` })),
      ]);

      assert.strictEqual(saved('team.md').trim().split('\n').length, 20);
      assert.deepStrictEqual(readdirSync(memoryDir), ['team.md']);
    });

    it('never writes outside the memory folder for a user id that is not a Slack id', async () => {
      const agent = await start({ userId: '../../escape' });

      const reply = await agent.call('remember', { scope: 'me', text: 'Prefers short answers' });

      assert.ok(reply.length > 0);
      assert.ok(!existsSync(path.join(base, 'escape.md')));
      assert.ok(!existsSync(memoryDir) || readdirSync(memoryDir, { recursive: true }).length === 0);
    });
  });

  describe('forget', () => {
    it('removes the lines containing the text, ignoring case, and reports them', async () => {
      seed(
        `users/${ALICE}.md`,
        '- Prefers short answers (2026-10-02, <@U0000000001>)\n- Lives in Hanoi (2026-10-03, <@U0000000001>)\n- Short on time Fridays (2026-10-04, <@U0000000001>)\n',
      );
      const agent = await start();

      const reply = await agent.call('forget', { scope: 'me', match: 'SHORT' });

      assert.strictEqual(saved(`users/${ALICE}.md`), '- Lives in Hanoi (2026-10-03, <@U0000000001>)\n');
      assert.match(reply, /2/);
      assert.match(reply, /Prefers short answers/);
      assert.match(reply, /Short on time Fridays/);
    });

    it('does not match on the date or author part of a line', async () => {
      seed(`users/${ALICE}.md`, '- Lives in Hanoi (2026-10-03, <@U0000000001>)\n');
      const agent = await start();

      await agent.call('forget', { scope: 'me', match: 'U0000000001' });

      assert.strictEqual(saved(`users/${ALICE}.md`), '- Lives in Hanoi (2026-10-03, <@U0000000001>)\n');
    });

    it('leaves the file alone and says so when nothing matches', async () => {
      seed(`users/${ALICE}.md`, '- Lives in Hanoi (2026-10-03, <@U0000000001>)\n');
      const agent = await start();

      const reply = await agent.call('forget', { scope: 'me', match: 'Berlin' });

      assert.strictEqual(saved(`users/${ALICE}.md`), '- Lives in Hanoi (2026-10-03, <@U0000000001>)\n');
      assert.match(reply, /nothing|no /i);
    });

    it('refuses to forget team memory for a non-owner', async () => {
      seed('team.md', '- Deploys go out on Tuesdays (2026-10-01, <@U0000000009>)\n');
      const agent = await start();

      const reply = await agent.call('forget', { scope: 'team', match: 'Deploys' });

      assert.match(saved('team.md'), /Deploys go out on Tuesdays/);
      assert.match(reply, /owner/i);
    });

    it('lets an owner forget team memory', async () => {
      seed('team.md', '- Deploys go out on Tuesdays (2026-10-01, <@U0000000009>)\n');
      const agent = await start({ userId: OWNER });

      await agent.call('forget', { scope: 'team', match: 'Deploys' });

      assert.strictEqual(saved('team.md'), '');
    });
  });
});
