import assert from 'node:assert';
import { beforeEach, describe, it, mock } from 'node:test';

import { buildFollowupActions } from '../../../agent/blocks.js';
import { createFollowupStore } from '../../../agent/followups.js';
import { createProfile, DEFAULT_PROFILE_DIR } from '../../../agent/profile.js';
import { handleFollowupButton } from '../../../listeners/actions/followup-buttons.js';

describe('handleFollowupButton', () => {
  let client;
  let deps;
  let sessions;
  let logger;

  beforeEach(() => {
    client = {
      chat: {
        postMessage: mock.fn(async () => ({ ok: true })),
        postEphemeral: mock.fn(async () => ({ ok: true })),
        update: mock.fn(async () => ({ ok: true })),
      },
    };
    logger = { warn: mock.fn(), error: mock.fn() };
    sessions = new Map([['C1:100.1', 'S0']]);
    deps = {
      runAgent: mock.fn(async () => ({ responseText: 'Here are the failures.', sessionId: 'S1' })),
      profile: () => createProfile([DEFAULT_PROFILE_DIR]),
      followups: createFollowupStore(),
      sessions: {
        getSession: (channel, ts) => sessions.get(`${channel}:${ts}`) ?? null,
        getLastTs: () => null,
        setSession: (channel, ts, id) => sessions.set(`${channel}:${ts}`, id),
      },
    };
  });

  function click(id, channel = 'C1') {
    const actions = buildFollowupActions([{ id, label: 'Show failures', prompt: '' }]);
    return {
      ack: mock.fn(async () => {}),
      body: {
        user: { id: 'U_CLICKER' },
        channel: { id: channel },
        actions: [{ action_id: /** @type {any} */ (actions.elements[0]).action_id, value: id }],
        message: {
          ts: '100.5',
          thread_ts: '100.1',
          text: 'Nightly build',
          blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Nightly build' } }, actions],
        },
      },
      client,
      context: {},
      logger,
    };
  }

  it('runs the stored prompt as the clicker in the thread session and replaces the buttons', async () => {
    const id = deps.followups.add({
      label: 'Show failures',
      prompt: 'List the failed jobs',
      channelId: 'C1',
      threadTs: '100.1',
    });

    await handleFollowupButton(click(id), deps);

    const [prompt, sessionId, agentDeps] = deps.runAgent.mock.calls[0].arguments;
    assert.strictEqual(prompt, 'List the failed jobs');
    assert.strictEqual(sessionId, 'S0');
    assert.strictEqual(agentDeps.userId, 'U_CLICKER');
    assert.strictEqual(agentDeps.source, 'followup');
    assert.strictEqual(agentDeps.trusted, undefined);
    assert.strictEqual(agentDeps.threadTs, '100.1');

    const update = client.chat.update.mock.calls[0].arguments[0];
    assert.strictEqual(update.ts, '100.5');
    assert.strictEqual(
      update.blocks.some((b) => b.type === 'actions'),
      false,
    );
    assert.match(JSON.stringify(update.blocks.at(-1)), /Show failures.*chosen by <@U_CLICKER>/);

    const reply = client.chat.postMessage.mock.calls[0].arguments[0];
    assert.strictEqual(reply.thread_ts, '100.1');
    assert.strictEqual(reply.markdown_text, undefined);
    assert.deepStrictEqual(reply.blocks[0], { type: 'markdown', text: 'Here are the failures.' });
    assert.strictEqual(reply.text, 'Here are the failures.');
    assert.strictEqual(sessions.get('C1:100.1'), 'S1');
  });

  it('fires each button once', async () => {
    const id = deps.followups.add({ label: 'Go', prompt: 'go', channelId: 'C1', threadTs: '100.1' });
    await handleFollowupButton(click(id), deps);
    await handleFollowupButton(click(id), deps);
    assert.strictEqual(deps.runAgent.mock.callCount(), 1);
    assert.strictEqual(client.chat.postEphemeral.mock.callCount(), 1);
  });

  it('answers an unknown id with an ephemeral note and runs nothing', async () => {
    await handleFollowupButton(click('nope'), deps);
    assert.strictEqual(deps.runAgent.mock.callCount(), 0);
    const note = client.chat.postEphemeral.mock.calls[0].arguments[0];
    assert.strictEqual(note.user, 'U_CLICKER');
    assert.strictEqual(note.text, deps.profile().text('slack/followup-unknown.md'));
  });

  it('refuses a button replayed into another channel', async () => {
    const id = deps.followups.add({ label: 'Go', prompt: 'go', channelId: 'C1', threadTs: '100.1' });
    await handleFollowupButton(click(id, 'C_OTHER'), deps);
    assert.strictEqual(deps.runAgent.mock.callCount(), 0);
  });

  it('posts the profile error in the thread when the run fails', async () => {
    deps.runAgent = mock.fn(async () => {
      throw new Error('boom');
    });
    const id = deps.followups.add({ label: 'Go', prompt: 'go', channelId: 'C1', threadTs: '100.1' });
    await handleFollowupButton(click(id), deps);
    const reply = client.chat.postMessage.mock.calls[0].arguments[0];
    assert.strictEqual(reply.text, deps.profile().error(new Error('boom')));
  });
});

describe('createFollowupStore', () => {
  it('drops the oldest entries past its limit', () => {
    const store = createFollowupStore(2);
    const first = store.add({ label: 'a', prompt: 'a', channelId: 'C', threadTs: '1' });
    store.add({ label: 'b', prompt: 'b', channelId: 'C', threadTs: '1' });
    store.add({ label: 'c', prompt: 'c', channelId: 'C', threadTs: '1' });
    assert.strictEqual(store.size, 2);
    assert.strictEqual(store.take(first), undefined);
  });
});
