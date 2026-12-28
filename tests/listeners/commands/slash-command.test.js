import assert from 'node:assert';
import { beforeEach, describe, it, mock } from 'node:test';

import { createProfile, DEFAULT_PROFILE_DIR } from '../../../agent/profile.js';
import { handleSlashCommand } from '../../../listeners/commands/slash-command.js';

describe('handleSlashCommand', () => {
  let client;
  let deps;
  let sessions;
  let logger;

  beforeEach(() => {
    client = {
      chat: { postMessage: mock.fn(async (message) => ({ ok: true, ts: message.thread_ts ? '200.2' : '200.1' })) },
    };
    logger = { error: mock.fn() };
    sessions = new Map();
    deps = {
      runAgent: mock.fn(async () => ({ responseText: 'Because the cache expired.', sessionId: 'S1' })),
      profile: () => createProfile([DEFAULT_PROFILE_DIR]),
      sessions: {
        getSession: (channel, ts) => sessions.get(`${channel}:${ts}`) ?? null,
        getLastTs: () => null,
        setSession: (channel, ts, id) => sessions.set(`${channel}:${ts}`, id),
      },
    };
  });

  function invoke(text = 'is the build red') {
    return {
      ack: mock.fn(async () => {}),
      respond: mock.fn(async () => {}),
      client,
      logger,
      context: { userToken: 'xoxp-test' },
      command: { command: '/why', text, channel_id: 'C1', user_id: 'U1' },
    };
  }

  it('acks, opens a thread and runs the command as the user who typed it', async () => {
    const args = invoke();
    await handleSlashCommand(/** @type {any} */ (args), deps);

    assert.strictEqual(args.ack.mock.callCount(), 1);
    const [start, reply] = client.chat.postMessage.mock.calls.map((call) => call.arguments[0]);
    assert.strictEqual(start.channel, 'C1');
    assert.match(start.text, /<@U1>/);
    assert.match(start.text, /\/why/);

    const [prompt, sessionId, agentDeps] = deps.runAgent.mock.calls[0].arguments;
    assert.strictEqual(prompt, '/why is the build red');
    assert.strictEqual(sessionId, undefined);
    assert.strictEqual(agentDeps.userId, 'U1');
    assert.strictEqual(agentDeps.source, 'command');
    assert.strictEqual(agentDeps.trusted, undefined);
    assert.strictEqual(agentDeps.threadTs, '200.1');

    assert.strictEqual(reply.thread_ts, '200.1');
    assert.strictEqual(reply.markdown_text, undefined);
    assert.deepStrictEqual(reply.blocks[0], { type: 'markdown', text: 'Because the cache expired.' });
    assert.strictEqual(reply.text, 'Because the cache expired.');
    assert.strictEqual(sessions.get('C1:200.1'), 'S1');
  });

  it('runs a command with no arguments', async () => {
    await handleSlashCommand(/** @type {any} */ (invoke('')), deps);
    assert.strictEqual(deps.runAgent.mock.calls[0].arguments[0], '/why');
  });

  it('tells only the user when the bot cannot post in the channel', async () => {
    client.chat.postMessage = mock.fn(async () => {
      throw new Error('not_in_channel');
    });
    const args = invoke();
    await handleSlashCommand(/** @type {any} */ (args), deps);
    assert.strictEqual(deps.runAgent.mock.callCount(), 0);
    assert.strictEqual(args.respond.mock.calls[0].arguments[0].response_type, 'ephemeral');
  });

  it('posts the error in the thread when the run fails', async () => {
    deps.runAgent = mock.fn(async () => {
      throw new Error('boom');
    });
    await handleSlashCommand(/** @type {any} */ (invoke()), deps);
    const last = client.chat.postMessage.mock.calls.at(-1).arguments[0];
    assert.strictEqual(last.thread_ts, '200.1');
    assert.match(last.text, /boom/);
  });
});
