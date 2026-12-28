import assert from 'node:assert';
import { describe, it, mock } from 'node:test';
import { formatThreadMessage, readableThread, readThread } from '../../thread-context/thread-history.js';

describe('readThread', () => {
  it('reads every page of the thread and names each author', async () => {
    const pages = [
      [{ ts: '1', user: 'U1', text: 'first' }],
      [
        { ts: '2', bot_id: 'B1', bot_profile: { name: 'stats-bot' }, text: 'second' },
        { ts: '3', bot_id: 'B2', username: 'webhook', text: 'third' },
      ],
    ];
    const calls = [];
    const client = {
      conversations: {
        replies: async (args) => {
          calls.push(args);
          const index = args.cursor ? Number(args.cursor) : 0;
          return { messages: pages[index], response_metadata: { next_cursor: index === 0 ? '1' : '' } };
        },
      },
    };
    const text = await readThread(/** @type {any} */ (client), 'C1', '1');
    assert.strictEqual(text, '<@U1>: first\nstats-bot: second\nwebhook: third');
    assert.deepStrictEqual(
      calls.map((c) => [c.channel, c.ts, c.cursor]),
      [
        ['C1', '1', undefined],
        ['C1', '1', '1'],
      ],
    );
  });

  it('names the files attached to each message without downloading them', async () => {
    const client = {
      conversations: {
        replies: async () => ({
          messages: [
            { ts: '1', user: 'U1', text: 'see this', files: [{ id: 'F1', name: 'screenshot.png' }, { id: 'F2' }] },
            { ts: '2', user: 'U2', text: 'ok' },
          ],
          response_metadata: { next_cursor: '' },
        }),
      },
    };
    const text = await readThread(/** @type {any} */ (client), 'C1', '1');
    assert.strictEqual(text, '<@U1>: see this\n  - file: screenshot.png\n  - file: F2\n<@U2>: ok');
  });

  it('keeps the full text unless a limit is given', () => {
    const message = { ts: '1', user: 'U1', text: 'x'.repeat(5000) };
    assert.strictEqual(formatThreadMessage(message).length, '<@U1>: '.length + 5000);
    assert.strictEqual(formatThreadMessage(message, 10), `<@U1>: ${'x'.repeat(10)}`);
  });
});

describe('readThread mentions', () => {
  const user = (id, name, realName) => ({ user: { id, name, real_name: realName, profile: { display_name: '' } } });

  it('names the author and every tagged user and looks each one up once', async () => {
    const people = {
      U0100000001: user('U0100000001', 'jane.doe', 'Jane Doe'),
      U0100000002: user('U0100000002', 'sam.lee', 'Sam Lee'),
    };
    const info = mock.fn(async ({ user: id }) => people[id]);
    const client = {
      users: { info },
      conversations: {
        replies: async () => ({
          messages: [
            { ts: '1', user: 'U0100000001', text: 'ticket goes to <@U0100000002|sam>' },
            { ts: '2', user: 'U0100000002', text: 'thanks <@U0100000001>' },
          ],
          response_metadata: { next_cursor: '' },
        }),
      },
    };
    const text = await readThread(/** @type {any} */ (client), 'C1', '1');
    assert.strictEqual(
      text,
      [
        '<@U0100000001> (Jane Doe, @jane.doe): ticket goes to <@U0100000002> (Sam Lee, @sam.lee)',
        '<@U0100000002> (Sam Lee, @sam.lee): thanks <@U0100000001> (Jane Doe, @jane.doe)',
      ].join('\n'),
    );
    assert.strictEqual(info.mock.callCount(), 2);
  });

  it('does not look up the bot own id', async () => {
    const info = mock.fn(async () => ({ user: { name: 'x' } }));
    const client = {
      users: { info },
      conversations: {
        replies: async () => ({
          messages: [{ ts: '1', user: 'U0100000009', text: 'hello' }],
          response_metadata: { next_cursor: '' },
        }),
      },
    };
    const text = await readThread(/** @type {any} */ (client), 'C1', '1', 'U0100000009');
    assert.strictEqual(text, '<@U0100000009>: hello');
    assert.strictEqual(info.mock.callCount(), 0);
  });
});

describe('formatThreadMessage cut', () => {
  it('backs up to the start of a tag the limit would split', () => {
    const message = { ts: '1', user: 'U1', text: `${'x'.repeat(8)}<@U0200000001> tail` };
    assert.strictEqual(formatThreadMessage(message, 12), `<@U1>: ${'x'.repeat(8)}`);
    assert.strictEqual(
      formatThreadMessage(message, 8 + '<@U0200000001>'.length),
      `<@U1>: ${'x'.repeat(8)}<@U0200000001>`,
    );
  });
});

describe('readableThread', () => {
  const current = { channelId: 'C1', threadTs: '1.0' };

  it('reads the current thread for anyone when no target is given', () => {
    assert.deepStrictEqual(readableThread({}, current, false), { channel: 'C1', threadTs: '1.0' });
    assert.deepStrictEqual(readableThread({ channel: 'C1', thread_ts: '1.0' }, current, false), {
      channel: 'C1',
      threadTs: '1.0',
    });
  });

  it('refuses another channel or thread to a non-owner', () => {
    assert.strictEqual(readableThread({ channel: 'C2' }, current, false), null);
    assert.strictEqual(readableThread({ thread_ts: '2.0' }, current, false), null);
    assert.strictEqual(readableThread({ channel: 'C2', thread_ts: '2.0' }, current, false), null);
  });

  it('lets an owner read any channel and thread', () => {
    assert.deepStrictEqual(readableThread({ channel: 'C2', thread_ts: '2.0' }, current, true), {
      channel: 'C2',
      threadTs: '2.0',
    });
  });
});
