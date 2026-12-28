import assert from 'node:assert';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, it, mock } from 'node:test';

import { NO_REPLY } from '../../../agent/conversation.js';
import { createProfile, DEFAULT_PROFILE_DIR } from '../../../agent/profile.js';
import { handleAppMentioned, stripBotMention } from '../../../listeners/events/app-mentioned.js';

describe('stripBotMention', () => {
  it('keeps other users the message is about', () => {
    assert.strictEqual(stripBotMention('<@U_SELF> say hello to <@U_OTHER>', 'U_SELF'), 'say hello to <@U_OTHER>');
  });

  it('removes every mention of the bot, labelled or not', () => {
    assert.strictEqual(stripBotMention('<@U_SELF|bot> ping <@U_SELF>', 'U_SELF'), 'ping');
  });

  it('leaves the text alone when the bot id is unknown', () => {
    assert.strictEqual(stripBotMention(' hi <@U_OTHER> ', undefined), 'hi <@U_OTHER>');
  });
});

describe('handleAppMentioned', () => {
  let deps;
  let say;

  beforeEach(() => {
    const filesDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'mention-files-')));
    say = mock.fn(async () => {});
    deps = {
      runAgent: mock.fn(async () => ({ responseText: 'A login form.', sessionId: 'S1' })),
      profile: () => createProfile([DEFAULT_PROFILE_DIR]),
      sessions: { getSession: () => null, getLastTs: () => null, setSession: () => {} },
      fetch: mock.fn(async () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })),
      filesDir: () => filesDir,
    };
  });

  /** @param {Record<string, unknown>} event */
  function invoke(event, client = {}, extra = {}) {
    return handleAppMentioned(
      /** @type {any} */ ({
        client,
        context: { userId: 'U1', botUserId: 'U_SELF', botToken: 'xoxb-test' },
        event: { type: 'app_mention', channel: 'C1', user: 'U1', ts: '1700000000.000100', ...event },
        logger: { error: mock.fn() },
        say,
        sayStream: () => ({ append: async () => {}, stop: async () => {} }),
        setStatus: async () => {},
        ...extra,
      }),
      deps,
    );
  }

  const spec = {
    id: 'F9',
    name: 'spec.pdf',
    mimetype: 'application/pdf',
    size: 4,
    mode: 'hosted',
    url_private_download: 'https://files.example.com/F9/download/spec.pdf',
  };

  it('shows the agent who is tagged next to the tag and leaves its own tag alone', async () => {
    const info = mock.fn(async () => ({
      user: { name: 'jane.doe', real_name: 'Jane Doe', profile: { display_name: '' } },
    }));
    await invoke({ text: '<@U_SELF> assign this to <@U0500000001|jane>' }, { users: { info } });

    assert.strictEqual(
      deps.runAgent.mock.calls[0].arguments[0],
      '<@U_SELF> assign this to <@U0500000001> (Jane Doe, @jane.doe)',
    );
    assert.strictEqual(info.mock.callCount(), 1);
  });

  it('hands attached files to the agent with their saved paths', async () => {
    await invoke({ text: '<@U_SELF> summarize this', files: [spec] });

    const prompt = deps.runAgent.mock.calls[0].arguments[0];
    assert.match(prompt, /summarize this/);
    const saved = prompt.match(/\S+spec\.pdf/)[0];
    assert.strictEqual(readFileSync(saved, 'utf8'), '%PDF');
  });

  it('tells the agent run it was started by a mention, with the attached file names', async () => {
    await invoke({ text: '<@U_SELF> summarize this', files: [spec] });

    const agentDeps = deps.runAgent.mock.calls[0].arguments[2];
    assert.strictEqual(agentDeps.source, 'mention');
    assert.deepStrictEqual(agentDeps.fileNames, ['spec.pdf']);
  });

  it('gives the agent the message text, so it can see who else is tagged', async () => {
    await invoke({ text: '<@U_SELF> step back <@U_OTHER>' });

    assert.strictEqual(deps.runAgent.mock.calls[0].arguments[2].messageText, '<@U_SELF> step back <@U_OTHER>');
  });

  it('runs the agent on a mention that only carries a file', async () => {
    await invoke({ text: '<@U_SELF>', files: [spec] });
    assert.strictEqual(deps.runAgent.mock.callCount(), 1);
    assert.strictEqual(say.mock.callCount(), 0);
  });

  it('greets a mention with no text and no files', async () => {
    await invoke({ text: '<@U_SELF>' });
    assert.strictEqual(deps.runAgent.mock.callCount(), 0);
    assert.strictEqual(say.mock.callCount(), 1);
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

    it('posts nothing when told to step back, but keeps the session and clears the status', async () => {
      deps.runAgent = mock.fn(async () => ({ responseText: `\n${NO_REPLY}\n`, sessionId: 'S1' }));

      await invoke({ text: '<@U_SELF> step back\n\ncan you help to set it up <@U_OTHER>?' }, {}, extra);

      assert.strictEqual(streamer.append.mock.callCount(), 0);
      assert.strictEqual(streamer.stop.mock.callCount(), 0);
      assert.strictEqual(say.mock.callCount(), 0);
      assert.deepStrictEqual(setStatus.mock.calls.at(-1).arguments[0], { status: '' });
      assert.strictEqual(deps.sessions.setSession.mock.calls[0].arguments[2], 'S1');
    });

    it('still streams a normal answer', async () => {
      await invoke({ text: '<@U_SELF> what is this?' }, {}, extra);

      assert.strictEqual(streamer.append.mock.callCount(), 1);
      assert.deepStrictEqual(streamer.append.mock.calls[0].arguments[0], { markdown_text: 'A login form.' });
      assert.strictEqual(streamer.stop.mock.callCount(), 1);
    });
  });
});
