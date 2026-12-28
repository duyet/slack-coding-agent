import assert from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { runAgent } from '../../agent/agent.js';

const PERMALINK = 'https://example.slack.com/archives/C0000000001/p1700000000000100';

const PUBLIC_CHANNEL = { id: 'C0000000001', name: 'general', is_channel: true };

/**
 * @param {unknown} [permalink]
 * @param {Record<string, unknown> | Error} [channel]
 */
function stubClient(permalink = PERMALINK, channel = PUBLIC_CHANNEL) {
  return {
    conversations: {
      info: mock.fn(async () => {
        if (channel instanceof Error) throw channel;
        return { channel };
      }),
    },
    users: {
      info: mock.fn(async ({ user }) => ({
        user: { id: user, real_name: 'Jane Doe', profile: { display_name: 'jane' }, name: 'jane.doe' },
      })),
    },
    chat: {
      getPermalink: mock.fn(async () => {
        if (permalink instanceof Error) throw permalink;
        return { permalink };
      }),
    },
  };
}

/**
 * @param {Record<string, unknown>} deps
 * @returns {Promise<string>} The system prompt the run started the SDK with.
 */
async function systemPromptFor(deps) {
  /** @type {string} */
  let systemPrompt = '';
  const query = ({ options }) => {
    systemPrompt = options.systemPrompt;
    return (async function* () {})();
  };
  await runAgent('hello', undefined, /** @type {any} */ (deps), /** @type {any} */ (query));
  return systemPrompt;
}

describe('runAgent conversation block', () => {
  let base;

  const slack = (client, overrides = {}) => ({
    client,
    userId: 'U0000000001',
    channelId: 'C0000000001',
    threadTs: '1700000000.000100',
    messageTs: '1700000000.000200',
    source: 'mention',
    ...overrides,
  });

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'conversation-test-'));
    const file = path.join(base, 'config.json');
    writeFileSync(file, JSON.stringify({ workspacesDir: 'ws', profileDir: 'profile' }));
    process.env.AGENT_CONFIG = file;
  });

  afterEach(() => {
    delete process.env.AGENT_CONFIG;
    mock.restoreAll();
    rmSync(base, { recursive: true, force: true });
  });

  it('tells the agent its channel, thread, who asked and the thread link', async () => {
    const client = stubClient();

    const prompt = await systemPromptFor(slack(client));

    assert.match(prompt, /C0000000001/);
    assert.match(prompt, /1700000000\.000100/);
    assert.match(prompt, /<@U0000000001> \(Jane Doe, jane, @jane\.doe\)/);
    assert.ok(prompt.includes(PERMALINK));
    assert.deepStrictEqual(client.chat.getPermalink.mock.calls[0].arguments[0], {
      channel: 'C0000000001',
      message_ts: '1700000000.000100',
    });
  });

  it('still names the thread when the permalink lookup fails, without a link', async () => {
    const client = stubClient(new Error('message_not_found'));

    const prompt = await systemPromptFor(slack(client, { userId: 'U0000000002' }));

    assert.match(prompt, /C0000000001/);
    assert.match(prompt, /1700000000\.000100/);
    assert.match(prompt, /<@U0000000002> \(Jane Doe/);
    assert.ok(!prompt.includes('https://example.slack.com'));
  });

  it('leaves out the requester for runs that have no user, such as schedules', async () => {
    const client = stubClient();

    const prompt = await systemPromptFor(slack(client, { userId: '', trusted: true, source: 'schedule' }));

    assert.match(prompt, /C0000000001/);
    assert.ok(prompt.includes(PERMALINK));
    assert.strictEqual(client.users.info.mock.callCount(), 0);
  });

  describe('how the message reached the agent', () => {
    const lines = {
      mention: /mentioned you/,
      dm: /direct message to you/,
      thread: /did not mention you, so they may be talking to someone else/,
      command: /slash command/,
      schedule: /No person sent this message/,
      alert: /not a person asking you something/,
      followup: /clicked a button you posted/,
    };

    for (const [source, line] of Object.entries(lines)) {
      it(`says so for a ${source} run, so the agent knows whether it was actually addressed`, async () => {
        const prompt = await systemPromptFor(slack(stubClient(), { source }));

        assert.match(prompt, line);
        for (const [other, otherLine] of Object.entries(lines)) {
          if (other !== source) assert.doesNotMatch(prompt, otherLine);
        }
      });
    }

    it('adds nothing for an unknown or missing source', async () => {
      const known = await systemPromptFor(slack(stubClient(), { source: 'mention' }));
      const unknown = await systemPromptFor(slack(stubClient(), { source: 'carrier-pigeon' }));
      const missing = await systemPromptFor(slack(stubClient(), { source: undefined }));

      assert.ok(known.includes('mentioned you'));
      for (const prompt of [unknown, missing]) {
        assert.doesNotMatch(prompt, /mentioned you|direct message to you|reply in a thread you are part of/);
        assert.ok(prompt.includes('C0000000001'));
      }
    });
  });

  describe('channel', () => {
    it('names a public channel, so the agent knows who else may be reading', async () => {
      const client = stubClient();

      const prompt = await systemPromptFor(slack(client));

      assert.match(prompt, /a public channel, #general/);
      assert.deepStrictEqual(client.conversations.info.mock.calls[0].arguments[0], { channel: 'C0000000001' });
    });

    it('tells a private channel from a public one', async () => {
      const prompt = await systemPromptFor(
        slack(stubClient(PERMALINK, { name: 'secret-plans', is_private: true, is_group: true })),
      );

      assert.match(prompt, /a private channel, #secret-plans/);
    });

    it('says a direct message is one, without inventing a name', async () => {
      const prompt = await systemPromptFor(slack(stubClient(PERMALINK, { is_im: true, user: 'U0000000001' })));

      assert.match(prompt, /The channel is a direct message\./);
      assert.doesNotMatch(prompt, /, #\w/);
    });

    it('says a group direct message is one', async () => {
      const prompt = await systemPromptFor(slack(stubClient(PERMALINK, { name: 'mpdm-a--b-1', is_mpim: true })));

      assert.match(prompt, /The channel is a group direct message\./);
      assert.doesNotMatch(prompt, /mpdm/);
    });

    it('still builds the prompt when Slack cannot say what the channel is', async () => {
      const prompt = await systemPromptFor(slack(stubClient(PERMALINK, new Error('channel_not_found'))));

      assert.match(prompt, /C0000000001/);
      assert.ok(prompt.includes(PERMALINK));
      assert.doesNotMatch(prompt, /The channel is/);
    });
  });

  describe('tagged people', () => {
    const BOT = 'U0000000099';

    /** @param {string} prompt */
    const taggedLine = (prompt) => prompt.match(/^This message also tags: .*$/m)?.[0];

    it('lists the others a message tags but not the bot, so it can see who the message is for', async () => {
      const client = stubClient();

      const prompt = await systemPromptFor(
        slack(client, {
          botUserId: BOT,
          messageText: `<@${BOT}> step back, can you set it up <@U0000000005> or <@U0000000006|sam>?`,
        }),
      );

      const line = taggedLine(prompt);
      assert.match(line, /<@U0000000005> \(Jane Doe, jane, @jane\.doe\)/);
      assert.match(line, /<@U0000000006> \(Jane Doe, jane, @jane\.doe\)/);
      assert.ok(!line.includes(BOT));
      const looked = client.users.info.mock.calls.map((call) => call.arguments[0].user);
      assert.ok(!looked.includes(BOT));
    });

    it('adds nothing when only the bot is tagged', async () => {
      const prompt = await systemPromptFor(slack(stubClient(), { botUserId: BOT, messageText: `<@${BOT}> hello` }));

      assert.strictEqual(taggedLine(prompt), undefined);
    });

    it('adds nothing when the message tags nobody or its text is unknown', async () => {
      assert.strictEqual(taggedLine(await systemPromptFor(slack(stubClient(), { messageText: 'hello' }))), undefined);
      assert.strictEqual(taggedLine(await systemPromptFor(slack(stubClient()))), undefined);
    });
  });

  describe('latest message', () => {
    it('tells a reply from the thread starter, so the agent reads the right message as the question', async () => {
      const prompt = await systemPromptFor(slack(stubClient(), { messageTs: '1700000000.000200' }));

      assert.match(prompt, /message you are answering is 1700000000\.000200/);
    });

    it('stays quiet when the message starts the thread', async () => {
      const prompt = await systemPromptFor(slack(stubClient(), { messageTs: '1700000000.000100' }));

      assert.doesNotMatch(prompt, /message you are answering/);
    });
  });

  it('adds nothing without a Slack client', async () => {
    const prompt = await systemPromptFor({ userId: 'U0000000003', channelId: 'C0000000001', threadTs: '1.1' });

    assert.ok(!prompt.includes('C0000000001'));
  });

  describe('prompt caching', () => {
    const INSTRUCTIONS = 'Always answer in haiku.';

    /**
     * @param {string} a
     * @param {string} b
     * @returns {number}
     */
    function sharedPrefixLength(a, b) {
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      return i;
    }

    it('keeps every stable block ahead of the text that changes per thread and user', async () => {
      mkdirSync(path.join(base, 'profile', 'prompts'), { recursive: true });
      writeFileSync(path.join(base, 'profile', 'prompts', 'instructions.md'), INSTRUCTIONS);
      mkdirSync(path.join(base, 'memory', 'users'), { recursive: true });
      writeFileSync(path.join(base, 'memory', 'users', 'U0000000001.md'), '- Prefers tabs over spaces\n');
      writeFileSync(path.join(base, 'memory', 'users', 'U0000000002.md'), '- Prefers spaces over tabs\n');

      const first = await systemPromptFor(slack(stubClient(), { botUserId: 'U0000000099' }));
      const second = await systemPromptFor(
        slack(stubClient(), {
          botUserId: 'U0000000099',
          userId: 'U0000000002',
          channelId: 'C0000000002',
          threadTs: '1700000000.000900',
        }),
      );

      const shared = first.slice(0, sharedPrefixLength(first, second));
      assert.ok(shared.includes(INSTRUCTIONS), 'instructions are in the prefix both runs share');
      assert.ok(shared.includes('<@U0000000099>'), 'bot identity is in the shared prefix');
      for (const prompt of [first, second]) {
        const after = prompt.slice(prompt.indexOf(INSTRUCTIONS) + INSTRUCTIONS.length);
        assert.match(after, /C000000000[12]/);
        assert.match(after, /Prefers (tabs over spaces|spaces over tabs)/);
      }
      assert.ok(first.length - shared.length < shared.length, 'most of the prompt is shared');
    });
  });
});
