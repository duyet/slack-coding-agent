import assert from 'node:assert';
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';
import { createProfile, DEFAULT_PROFILE_DIR } from '../../agent/profile.js';
import { SessionStore } from '../../thread-context/store.js';
import { runInThread, ThreadQueue } from '../../thread-context/thread-queue.js';

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const profile = () => createProfile([DEFAULT_PROFILE_DIR]);

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('ThreadQueue', () => {
  it('runs tasks for one thread in the order they arrived', async () => {
    const queue = new ThreadQueue();
    const gate = deferred();
    const log = [];
    const first = queue.run('C1', 'T1', async () => {
      log.push('first:start');
      await gate.promise;
      log.push('first:end');
    });
    const second = queue.run('C1', 'T1', async () => {
      log.push('second:start');
    });
    await tick();
    assert.deepStrictEqual(log, ['first:start']);
    gate.resolve();
    await Promise.all([first, second]);
    assert.deepStrictEqual(log, ['first:start', 'first:end', 'second:start']);
  });

  it('runs different threads at the same time', async () => {
    const queue = new ThreadQueue();
    const gate = deferred();
    const log = [];
    const slow = queue.run('C1', 'T1', async () => {
      log.push('T1:start');
      await gate.promise;
    });
    const other = queue.run('C1', 'T2', async () => {
      log.push('T2:start');
    });
    const sameTsOtherChannel = queue.run('C2', 'T1', async () => {
      log.push('C2:start');
    });
    await Promise.all([other, sameTsOtherChannel]);
    assert.deepStrictEqual(log, ['T1:start', 'T2:start', 'C2:start']);
    gate.resolve();
    await slow;
  });

  it('runs the next task after one fails and still rejects the failed one', async () => {
    const queue = new ThreadQueue();
    const failed = queue.run('C1', 'T1', async () => {
      throw new Error('boom');
    });
    const next = queue.run('C1', 'T1', async () => 'ok');
    await assert.rejects(failed, /boom/);
    assert.strictEqual(await next, 'ok');
  });

  it('forgets a thread once its queue drains', async () => {
    const queue = new ThreadQueue();
    await queue.run('C1', 'T1', async () => {});
    await tick();
    assert.strictEqual(queue._tails.size, 0);
  });
});

describe('runInThread', () => {
  const agentDeps = { channelId: 'C1', threadTs: 'T1', messageTs: 'T1' };

  it('resumes the session the previous run in the thread stored', async () => {
    const sessions = new SessionStore();
    sessions.setSession('C1', 'T1', 'S0');
    const queue = new ThreadQueue();
    const gate = deferred();
    const seen = [];
    let runs = 0;
    const runAgent = async (_text, sessionId) => {
      seen.push(sessionId);
      runs += 1;
      const sessionIdForRun = `S${runs}`;
      if (runs === 1) await gate.promise;
      return { responseText: '', sessionId: sessionIdForRun };
    };

    const first = runInThread(sessions, runAgent, 'one', agentDeps, profile, queue);
    const second = runInThread(sessions, runAgent, 'two', agentDeps, profile, queue);
    await tick();
    assert.deepStrictEqual(seen, ['S0']);
    gate.resolve();
    await Promise.all([first, second]);
    assert.deepStrictEqual(seen, ['S0', 'S1']);
    assert.strictEqual(sessions.getSession('C1', 'T1'), 'S2');
  });

  it('passes undefined for a thread with no session and keeps the stored one when the run returns none', async () => {
    const sessions = new SessionStore();
    const seen = [];
    const runAgent = async (_text, sessionId) => {
      seen.push(sessionId);
      return { responseText: '', sessionId: null };
    };
    await runInThread(sessions, runAgent, 'one', agentDeps, profile, new ThreadQueue());
    assert.deepStrictEqual(seen, [undefined]);
    assert.strictEqual(sessions.getSession('C1', 'T1'), null);
  });

  it('lets a failed run go without blocking the next one', async () => {
    const sessions = new SessionStore();
    const queue = new ThreadQueue();
    const failing = runInThread(
      sessions,
      async () => Promise.reject(new Error('boom')),
      'one',
      agentDeps,
      profile,
      queue,
    );
    const next = runInThread(
      sessions,
      async () => ({ responseText: 'ok', sessionId: 'S1' }),
      'two',
      agentDeps,
      profile,
      queue,
    );
    await assert.rejects(failing, /boom/);
    assert.strictEqual((await next).responseText, 'ok');
    assert.strictEqual(sessions.getSession('C1', 'T1'), 'S1');
  });
});

describe('runInThread thread history', () => {
  const replies = [
    { ts: '100.000', user: 'U1', text: 'how many trips last week?' },
    { ts: '101.000', bot_id: 'B1', bot_profile: { name: 'stats-bot' }, text: 'There were 42 trips.' },
    { ts: '102.000', user: 'U2', text: 'nice' },
    { ts: '103.000', user: 'U1', text: '<@UBOT> anything we can improve?' },
  ];

  function fakeClient(pages = [replies]) {
    const calls = [];
    return {
      calls,
      conversations: {
        replies: async (args) => {
          calls.push(args);
          const index = args.cursor ? Number(args.cursor) : 0;
          const next = index + 1 < pages.length ? String(index + 1) : '';
          return { messages: pages[index], response_metadata: { next_cursor: next } };
        },
      },
    };
  }

  function capture() {
    const prompts = [];
    const runAgent = async (text) => {
      prompts.push(text);
      return { responseText: 'ok', sessionId: 'S1' };
    };
    return { prompts, runAgent };
  }

  it('gives a thread with no session every earlier message, across pages, without the current one', async () => {
    const client = fakeClient([replies.slice(0, 2), replies.slice(2)]);
    const { prompts, runAgent } = capture();
    const deps = { client, channelId: 'C1', threadTs: '100.000', messageTs: '103.000' };
    await runInThread(new SessionStore(), runAgent, 'anything we can improve?', deps, profile, new ThreadQueue());
    assert.strictEqual(client.calls.length, 2);
    assert.match(prompts[0], /<@U1>: how many trips last week\?/);
    assert.match(prompts[0], /stats-bot: There were 42 trips\./);
    assert.match(prompts[0], /<@U2>: nice/);
    assert.doesNotMatch(prompts[0], /<@UBOT>/);
    assert.doesNotMatch(prompts[0], /left out/);
    assert.ok(prompts[0].trimEnd().endsWith('anything we can improve?'));
  });

  it('gives a resumed session only the messages after the last one it saw', async () => {
    const sessions = new SessionStore();
    sessions.setSession('C1', '100.000', 'S0', '101.000');
    const client = fakeClient();
    const { prompts, runAgent } = capture();
    const deps = { client, channelId: 'C1', threadTs: '100.000', messageTs: '103.000' };
    await runInThread(sessions, runAgent, 'go', deps, profile, new ThreadQueue());
    assert.strictEqual(client.calls[0].oldest, '101.000');
    assert.match(prompts[0], /<@U2>: nice/);
    assert.doesNotMatch(prompts[0], /42 trips/);
    assert.strictEqual(sessions.getLastTs('C1', '100.000'), '103.000');
  });

  it('sends the text alone when the session already saw every earlier message', async () => {
    const sessions = new SessionStore();
    sessions.setSession('C1', '100.000', 'S0', '102.000');
    const { prompts, runAgent } = capture();
    const deps = { client: fakeClient(), channelId: 'C1', threadTs: '100.000', messageTs: '103.000' };
    await runInThread(sessions, runAgent, 'go', deps, profile, new ThreadQueue());
    assert.deepStrictEqual(prompts, ['go']);
  });

  it('keeps the newest messages of a long thread and says how many were left out', async () => {
    const long = Array.from({ length: 205 }, (_, i) => ({ ts: `${100 + i}.000`, user: 'U1', text: `message ${i}` }));
    const { prompts, runAgent } = capture();
    const deps = { client: fakeClient([long]), channelId: 'C1', threadTs: '100.000', messageTs: '400.000' };
    await runInThread(new SessionStore(), runAgent, 'go', deps, profile, new ThreadQueue());
    assert.match(prompts[0], /^5 older unseen messages are left out of this list\.$/m);
    assert.match(prompts[0], /read_thread/);
    assert.doesNotMatch(prompts[0], /message 4\n/);
    assert.match(prompts[0], /message 5\n/);
    assert.match(prompts[0], /message 204\n/);
  });

  it('does not read history for a top-level message', async () => {
    const client = fakeClient();
    const { prompts, runAgent } = capture();
    const deps = { client, channelId: 'C1', threadTs: '103.000', messageTs: '103.000' };
    await runInThread(new SessionStore(), runAgent, 'hi', deps, profile, new ThreadQueue());
    assert.strictEqual(client.calls.length, 0);
    assert.deepStrictEqual(prompts, ['hi']);
  });

  it('still runs the agent with the plain text when Slack refuses the history call', async () => {
    const client = {
      conversations: {
        replies: async () => {
          throw new Error('missing_scope');
        },
      },
    };
    const { prompts, runAgent } = capture();
    const deps = { client, channelId: 'C1', threadTs: '100.000', messageTs: '103.000' };
    const result = await runInThread(new SessionStore(), runAgent, 'hi', deps, profile, new ThreadQueue());
    assert.strictEqual(result.responseText, 'ok');
    assert.deepStrictEqual(prompts, ['hi']);
  });
});

describe('runInThread files on earlier messages', () => {
  const png = {
    id: 'F1',
    name: 'screenshot.png',
    mimetype: 'image/png',
    size: 4,
    mode: 'hosted',
    url_private_download: 'https://files.example.com/F1/download/screenshot.png',
  };
  const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const replies = [
    { ts: '100.000', user: 'U1', text: '<@UBOT> what is wrong here?', files: [png] },
    { ts: '101.000', bot_id: 'B1', text: 'I cannot see the image.' },
    { ts: '102.000', user: 'U1', text: 'try again' },
  ];

  function setup() {
    const root = path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'thread-files-'))), '.slack-files');
    const fetch = mock.fn(
      async () => new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } }),
    );
    const client = {
      token: 'xoxb-test',
      conversations: { replies: async () => ({ messages: replies, response_metadata: { next_cursor: '' } }) },
    };
    const prompts = [];
    const runAgent = async (text) => {
      prompts.push(text);
      return { responseText: 'ok', sessionId: 'S1' };
    };
    const deps = { client, channelId: 'C1', threadTs: '100.000', messageTs: '102.000' };
    const run = () =>
      runInThread(new SessionStore(), runAgent, 'try again', deps, profile, new ThreadQueue(), {
        fetch,
        root: () => root,
      });
    return { root, fetch, prompts, run };
  }

  it('saves the image from the parent message and lists its path under that message', async () => {
    const { root, fetch, prompts, run } = setup();
    await run();
    const saved = path.join(root, 'C1-100.000', 'F1-screenshot.png');
    assert.deepStrictEqual(readFileSync(saved), PNG_BYTES);
    assert.strictEqual(new Headers(fetch.mock.calls[0].arguments[1].headers).get('authorization'), 'Bearer xoxb-test');
    assert.ok(prompts[0].includes(`<@U1>: <@UBOT> what is wrong here?\n  - screenshot.png: ${saved}`));
    assert.ok(prompts[0].trimEnd().endsWith('try again'));
  });

  it('does not download a file again that an earlier run already saved', async () => {
    const { fetch, run } = setup();
    await run();
    await run();
    assert.strictEqual(fetch.mock.callCount(), 1);
  });

  it('lists a file it could not save instead of failing the run', async () => {
    const { root, prompts, run, fetch } = setup();
    fetch.mock.mockImplementation(async () => new Response('nope', { status: 403 }));
    await run();
    assert.match(prompts[0], /- screenshot\.png: not saved, download failed with HTTP 403/);
    assert.ok(!existsSync(path.join(root, 'C1-100.000', 'F1-screenshot.png')));
  });
});

describe('runInThread mentions', () => {
  const people = {
    U0300000001: { user: { name: 'jane.doe', real_name: 'Jane Doe', profile: { display_name: '' } } },
    U0300000002: { user: { name: 'sam.lee', real_name: 'Sam Lee', profile: { display_name: '' } } },
    U0300000005: { user: { name: 'jane.doe', real_name: 'Jane Doe', profile: { display_name: '' } } },
    U0300000006: { user: { name: 'sam.lee', real_name: 'Sam Lee', profile: { display_name: '' } } },
  };

  function clientWith(messages) {
    const info = mock.fn(async ({ user }) => people[user]);
    return {
      info,
      users: { info },
      conversations: { replies: async () => ({ messages, response_metadata: { next_cursor: '' } }) },
    };
  }

  function capture() {
    const prompts = [];
    const runAgent = async (text) => {
      prompts.push(text);
      return { responseText: 'ok', sessionId: 'S1' };
    };
    return { prompts, runAgent };
  }

  it('names the people tagged in the new message', async () => {
    const client = clientWith([]);
    const { prompts, runAgent } = capture();
    const deps = { client, channelId: 'C1', threadTs: 'T1', messageTs: 'T1', botUserId: 'U0300000009' };
    await runInThread(
      new SessionStore(),
      runAgent,
      '<@U0300000009> assign it to <@U0300000001>',
      deps,
      profile,
      new ThreadQueue(),
    );
    assert.strictEqual(prompts[0], '<@U0300000009> assign it to <@U0300000001> (Jane Doe, @jane.doe)');
  });

  it('names the author and the tags of earlier thread messages and looks each user up once', async () => {
    const client = clientWith([
      { ts: '100.000', user: 'U0300000005', text: 'sam, can you take <@U0300000006>?' },
      { ts: '101.000', user: 'U0300000006', text: 'ping <@U0300000005>' },
      { ts: '102.000', user: 'U0300000005', text: 'now' },
    ]);
    const { prompts, runAgent } = capture();
    const deps = { client, channelId: 'C1', threadTs: '100.000', messageTs: '102.000' };
    await runInThread(new SessionStore(), runAgent, 'done?', deps, profile, new ThreadQueue());
    assert.match(
      prompts[0],
      /<@U0300000005> \(Jane Doe, @jane\.doe\): sam, can you take <@U0300000006> \(Sam Lee, @sam\.lee\)\?/,
    );
    assert.match(prompts[0], /<@U0300000006> \(Sam Lee, @sam\.lee\): ping <@U0300000005> \(Jane Doe, @jane\.doe\)/);
    assert.strictEqual(client.info.mock.callCount(), 2);
  });

  it('keeps the raw tag when a lookup fails', async () => {
    const client = clientWith([{ ts: '100.000', user: 'U0300000003', text: 'cc <@U0300000004>' }]);
    const { prompts, runAgent } = capture();
    const warn = mock.method(console, 'warn', () => {});
    try {
      const deps = { client, channelId: 'C1', threadTs: '100.000', messageTs: '102.000' };
      await runInThread(new SessionStore(), runAgent, 'ok', deps, profile, new ThreadQueue());
    } finally {
      warn.mock.restore();
    }
    assert.match(prompts[0], /<@U0300000003>: cc <@U0300000004>\n/);
  });

  it('does not split a tag the history cut lands in, and never cuts the new message', async () => {
    const filler = 'x'.repeat(3990);
    const client = clientWith([
      { ts: '100.000', user: 'U0300000001', text: `${filler}<@U0300000002> tail` },
      { ts: '102.000', user: 'U0300000001', text: 'now' },
    ]);
    const { prompts, runAgent } = capture();
    const deps = { client, channelId: 'C1', threadTs: '100.000', messageTs: '102.000' };
    const longText = `${'y'.repeat(5000)} <@U0300000002>`;
    await runInThread(new SessionStore(), runAgent, longText, deps, profile, new ThreadQueue());
    for (const tag of prompts[0].match(/<@\S*/g) ?? []) assert.match(tag, /^<@U0300000\d{3}>/);
    assert.match(prompts[0], new RegExp(`${filler}\\n`));
    assert.ok(prompts[0].trimEnd().endsWith(`${'y'.repeat(5000)} <@U0300000002> (Sam Lee, @sam.lee)`));
  });
});
