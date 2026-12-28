import assert from 'node:assert';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, it, mock } from 'node:test';

import { NO_REPLY } from '../../../agent/conversation.js';
import { createProfile, DEFAULT_PROFILE_DIR } from '../../../agent/profile.js';
import { handleMessage } from '../../../listeners/events/message.js';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const screenshot = {
  id: 'F1',
  name: 'screenshot.png',
  mimetype: 'image/png',
  size: 4,
  mode: 'hosted',
  url_private_download: 'https://files.example.com/F1/download/screenshot.png',
};

describe('handleMessage', () => {
  let deps;
  let say;

  beforeEach(() => {
    const filesDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'message-files-')));
    say = mock.fn(async () => {});
    deps = {
      runAgent: mock.fn(async () => ({ responseText: 'It shows a stack trace.', sessionId: 'S1' })),
      profile: () => createProfile([DEFAULT_PROFILE_DIR]),
      sessions: { getSession: () => null, getLastTs: () => null, setSession: () => {} },
      fetch: mock.fn(async () => new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } })),
      filesDir: () => filesDir,
    };
  });

  /** @param {Record<string, unknown>} event */
  function invoke(event, client = {}, extra = {}) {
    return handleMessage(
      /** @type {any} */ ({
        client,
        context: { userId: 'U1', botUserId: 'U_SELF', botToken: 'xoxb-test' },
        event: { type: 'message', channel: 'D1', channel_type: 'im', user: 'U1', ts: '1700000000.000100', ...event },
        logger: { error: mock.fn() },
        say,
        sayStream: () => ({ append: async () => {}, stop: async () => {} }),
        setStatus: async () => {},
        ...extra,
      }),
      deps,
    );
  }

  it('hands a DM with an uploaded image to the agent with the saved path', async () => {
    await invoke({ subtype: 'file_share', text: 'what is this error?', files: [screenshot] });

    assert.strictEqual(deps.runAgent.mock.callCount(), 1);
    const prompt = deps.runAgent.mock.calls[0].arguments[0];
    assert.match(prompt, /what is this error\?/);
    const saved = prompt.match(/\S+screenshot\.png/)[0];
    assert.deepStrictEqual(readFileSync(saved), PNG_BYTES);
    assert.match(prompt, /Read/);
  });

  it('shows the agent who a DM tags', async () => {
    const info = mock.fn(async () => ({
      user: { name: 'jane.doe', real_name: 'Jane Doe', profile: { display_name: '' } },
    }));
    await invoke({ text: 'assign the ticket to <@U0400000001>' }, { users: { info } });

    assert.strictEqual(
      deps.runAgent.mock.calls[0].arguments[0],
      'assign the ticket to <@U0400000001> (Jane Doe, @jane.doe)',
    );
    assert.deepStrictEqual(info.mock.calls[0].arguments[0], { user: 'U0400000001' });
  });

  it('keeps the raw tag when the user cannot be looked up', async () => {
    const info = mock.fn(async () => {
      throw new Error('missing_scope');
    });
    await invoke({ text: 'assign to <@U0400000002>' }, { users: { info } });

    assert.strictEqual(deps.runAgent.mock.calls[0].arguments[0], 'assign to <@U0400000002>');
  });

  it('tells a DM run from a thread reply run', async () => {
    deps.sessions.getSession = () => 'S1';
    await invoke({ text: 'hello' });
    await invoke({ text: 'and again', channel: 'C1', channel_type: 'channel', thread_ts: '1700000000.000001' });

    assert.deepStrictEqual(
      deps.runAgent.mock.calls.map((call) => call.arguments[2].source),
      ['dm', 'thread'],
    );
  });

  it('leaves a thread reply that mentions the bot to app_mention, so the bot answers it once', async () => {
    deps.sessions.getSession = () => 'S1';
    const thread = { channel: 'C1', channel_type: 'channel', thread_ts: '1700000000.000001' };
    await invoke({ ...thread, text: '<@U_SELF> can you check this?' });
    await invoke({ ...thread, text: 'and this one too' });
    assert.deepStrictEqual(
      deps.runAgent.mock.calls.map((call) => call.arguments[0]),
      ['and this one too'],
    );
  });

  it('still answers a DM that mentions the bot, since DMs get no app_mention', async () => {
    await invoke({ text: '<@U_SELF> hello' });
    assert.strictEqual(deps.runAgent.mock.callCount(), 1);
  });

  it('gives the agent the message text, so it can see who else is tagged', async () => {
    await invoke({ text: 'can you set it up <@U_OTHER>?' });

    assert.strictEqual(deps.runAgent.mock.calls[0].arguments[2].messageText, 'can you set it up <@U_OTHER>?');
  });

  it('passes the names of attached files to the run', async () => {
    await invoke({ subtype: 'file_share', text: 'what is this error?', files: [screenshot] });
    assert.deepStrictEqual(deps.runAgent.mock.calls[0].arguments[2].fileNames, ['screenshot.png']);
  });

  it('still ignores edits and deletes', async () => {
    await invoke({ subtype: 'message_changed', text: 'edited' });
    await invoke({ subtype: 'message_deleted' });
    assert.strictEqual(deps.runAgent.mock.callCount(), 0);
  });

  it('passes a plain DM through unchanged', async () => {
    await invoke({ text: 'hello' });
    assert.strictEqual(deps.runAgent.mock.calls[0].arguments[0], 'hello');
    assert.strictEqual(deps.fetch.mock.callCount(), 0);
  });

  describe('when the agent stays silent', () => {
    let streamer;
    let setStatus;
    let extra;

    beforeEach(() => {
      streamer = { append: mock.fn(async () => {}), stop: mock.fn(async () => {}) };
      setStatus = mock.fn(async () => {});
      extra = { sayStream: () => streamer, setStatus };
      deps.sessions.setSession = mock.fn();
    });

    it('posts nothing in a thread when told to step back, but keeps the session and clears the status', async () => {
      deps.sessions.getSession = () => 'S0';
      deps.runAgent = mock.fn(async () => ({ responseText: NO_REPLY, sessionId: 'S1' }));

      await invoke(
        {
          text: 'can you help to set it up <@U_OTHER>?',
          channel: 'C1',
          channel_type: 'channel',
          thread_ts: '1700000000.000001',
        },
        {},
        extra,
      );

      assert.strictEqual(streamer.append.mock.callCount(), 0);
      assert.strictEqual(streamer.stop.mock.callCount(), 0);
      assert.strictEqual(say.mock.callCount(), 0);
      assert.deepStrictEqual(setStatus.mock.calls.at(-1).arguments[0], { status: '' });
      assert.strictEqual(deps.sessions.setSession.mock.calls[0].arguments[2], 'S1');
    });

    it('still streams a normal answer', async () => {
      await invoke({ text: 'hello' }, {}, extra);

      assert.strictEqual(streamer.append.mock.callCount(), 1);
      assert.deepStrictEqual(streamer.append.mock.calls[0].arguments[0], { markdown_text: 'It shows a stack trace.' });
      assert.strictEqual(streamer.stop.mock.callCount(), 1);
    });
  });
});
