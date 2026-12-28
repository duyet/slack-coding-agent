import assert from 'node:assert';
import { describe, it, mock } from 'node:test';

import { resolveMentions, UserDirectory } from '../../agent/slack-users.js';

const jane = {
  ok: true,
  user: {
    id: 'U0000000001',
    name: 'jane.doe',
    real_name: 'Jane Doe',
    is_bot: false,
    profile: { display_name: 'Jane' },
  },
};
const deploys = {
  ok: true,
  user: { id: 'U0000000002', name: 'deploybot', real_name: 'Deploy Bot', is_bot: true, profile: { display_name: '' } },
};

function clientWith(users) {
  const info = mock.fn(async ({ user }) => {
    if (!users[user]) throw new Error('user_not_found');
    return users[user];
  });
  return { info, client: /** @type {any} */ ({ users: { info } }) };
}

describe('resolveMentions', () => {
  it('puts the names and the username after the tag and keeps the tag so the agent can mention them back', async () => {
    const { client } = clientWith({ U0000000001: jane });
    const text = await resolveMentions(client, 'assign this to <@U0000000001> please', {
      directory: new UserDirectory(),
    });
    assert.strictEqual(text, 'assign this to <@U0000000001> (Jane Doe, Jane, @jane.doe) please');
  });

  it('marks a bot and leaves out a blank display name', async () => {
    const { client } = clientWith({ U0000000002: deploys });
    const text = await resolveMentions(client, '<@U0000000002> failed', { directory: new UserDirectory() });
    assert.strictEqual(text, '<@U0000000002> (Deploy Bot, @deploybot, bot) failed');
  });

  it('resolves the labelled form and drops the label', async () => {
    const { client } = clientWith({ U0000000001: jane });
    const text = await resolveMentions(client, 'cc <@U0000000001|jane>', { directory: new UserDirectory() });
    assert.strictEqual(text, 'cc <@U0000000001> (Jane Doe, Jane, @jane.doe)');
  });

  it('leaves the tag as it was when the lookup fails and does not throw', async () => {
    const { client } = clientWith({});
    const warn = mock.method(console, 'warn', () => {});
    try {
      const text = await resolveMentions(client, 'hi <@U0000000009|ghost> and <@U0000000008>', {
        directory: new UserDirectory(),
      });
      assert.strictEqual(text, 'hi <@U0000000009|ghost> and <@U0000000008>');
    } finally {
      warn.mock.restore();
    }
  });

  it('leaves the text alone when the client cannot look users up', async () => {
    const warn = mock.method(console, 'warn', () => {});
    try {
      const text = await resolveMentions(/** @type {any} */ ({}), 'hi <@U0000000001>', {
        directory: new UserDirectory(),
      });
      assert.strictEqual(text, 'hi <@U0000000001>');
    } finally {
      warn.mock.restore();
    }
  });

  it('looks each user up once however often they are tagged, and across calls', async () => {
    const { client, info } = clientWith({ U0000000001: jane, U0000000002: deploys });
    const directory = new UserDirectory();
    const first = await resolveMentions(client, '<@U0000000001> <@U0000000002> <@U0000000001>', { directory });
    const second = await resolveMentions(client, '<@U0000000001> again', { directory });
    assert.strictEqual(info.mock.callCount(), 2);
    assert.strictEqual(first.match(/Jane Doe/g)?.length, 2);
    assert.match(second, /^<@U0000000001> \(Jane Doe, Jane, @jane\.doe\) again$/);
  });

  it('looks up a user once when two calls ask at the same time', async () => {
    const { client, info } = clientWith({ U0000000001: jane });
    const directory = new UserDirectory();
    await Promise.all([
      resolveMentions(client, '<@U0000000001>', { directory }),
      resolveMentions(client, '<@U0000000001>', { directory }),
    ]);
    assert.strictEqual(info.mock.callCount(), 1);
  });

  it('looks a user up again after the cache entry expires', async () => {
    const { client, info } = clientWith({ U0000000001: jane });
    let now = 0;
    const directory = new UserDirectory(1000, () => now);
    await resolveMentions(client, '<@U0000000001>', { directory });
    now = 999;
    await resolveMentions(client, '<@U0000000001>', { directory });
    assert.strictEqual(info.mock.callCount(), 1);
    now = 1001;
    await resolveMentions(client, '<@U0000000001>', { directory });
    assert.strictEqual(info.mock.callCount(), 2);
  });

  it('tries a failed lookup again next time', async () => {
    const users = {};
    const { client, info } = clientWith(users);
    const directory = new UserDirectory();
    const warn = mock.method(console, 'warn', () => {});
    try {
      await resolveMentions(client, '<@U0000000001>', { directory });
      users.U0000000001 = jane;
      const text = await resolveMentions(client, '<@U0000000001>', { directory });
      assert.strictEqual(info.mock.callCount(), 2);
      assert.match(text, /Jane Doe/);
    } finally {
      warn.mock.restore();
    }
  });

  it('does not look up the skipped id', async () => {
    const { client, info } = clientWith({ U0000000001: jane });
    const text = await resolveMentions(client, '<@U0000000003> ask <@U0000000001>', {
      skip: 'U0000000003',
      directory: new UserDirectory(),
    });
    assert.strictEqual(text, '<@U0000000003> ask <@U0000000001> (Jane Doe, Jane, @jane.doe)');
    assert.strictEqual(info.mock.callCount(), 1);
  });

  it('does no lookup for text without a user tag', async () => {
    const { client, info } = clientWith({});
    const text = await resolveMentions(client, 'see <#C0000000001|general> and <!here>', {
      directory: new UserDirectory(),
    });
    assert.strictEqual(text, 'see <#C0000000001|general> and <!here>');
    assert.strictEqual(info.mock.callCount(), 0);
  });
});
