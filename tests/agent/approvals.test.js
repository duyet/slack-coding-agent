import assert from 'node:assert';
import { describe, it } from 'node:test';

import { answerApproval, requestApproval } from '../../agent/approvals.js';

function fakeClient() {
  const posts = [];
  const updates = [];
  return {
    posts,
    updates,
    chat: {
      postMessage: async (args) => {
        posts.push(args);
        return { ts: '1.1' };
      },
      update: async (args) => {
        updates.push(args);
        return {};
      },
    },
  };
}

/** @param {any} client */
const approvalId = (client) => client.posts[0].blocks[1].elements[0].value;

describe('approvals', () => {
  const base = { channelId: 'C1', threadTs: '1.0', summary: 'merge MR 12', prompt: 'Approve?', owners: ['U_OWNER'] };

  it('ignores clicks from non-owners and resolves on an owner click', async () => {
    const client = fakeClient();
    const pending = requestApproval({ ...base, client: /** @type {any} */ (client), timeoutMs: 5_000 });
    await new Promise((resolve) => setImmediate(resolve));
    const id = approvalId(client);
    assert.strictEqual(answerApproval(id, 'approve', 'U_OTHER'), 'not-owner');
    assert.strictEqual(answerApproval(id, 'approve', 'U_OWNER'), 'settled');
    assert.deepStrictEqual(await pending, { outcome: 'approved', userId: 'U_OWNER' });
    assert.strictEqual(answerApproval(id, 'approve', 'U_OWNER'), 'unknown');
    assert.strictEqual(client.updates.length, 1);
  });

  it('expires when nobody answers in time', async () => {
    const client = fakeClient();
    const result = await requestApproval({ ...base, client: /** @type {any} */ (client), timeoutMs: 10 });
    assert.strictEqual(result.outcome, 'expired');
  });
});
