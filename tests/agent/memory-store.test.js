import assert from 'node:assert';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { createMemoryStore } from '../../agent/memory.js';

describe('createMemoryStore', () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'memory-store-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const store = () => createMemoryStore({ dir, maxBytes: 8000, now: () => new Date('2026-10-29T10:00:00Z') });

  it('reads an empty string before anything is saved', async () => {
    assert.strictEqual(await store().read('team'), '');
    assert.strictEqual(await store().read('me', 'U0000000001'), '');
  });

  it('reports what happened to each write', async () => {
    const memory = store();
    const base = { scope: /** @type {const} */ ('me'), userId: 'U0000000001', authorId: 'U0000000001' };

    assert.strictEqual((await memory.remember({ ...base, text: 'a fact' })).status, 'saved');
    assert.strictEqual((await memory.remember({ ...base, text: 'A  FACT' })).status, 'duplicate');
    assert.strictEqual((await memory.remember({ ...base, text: ' ' })).status, 'empty');
    assert.strictEqual((await memory.remember({ ...base, text: 'x'.repeat(501) })).status, 'too-long');
  });

  it('refuses the me scope without a valid Slack user id and creates nothing', async () => {
    const memory = store();

    for (const userId of ['', '../team', 'u0000000001', 'U1/../../x', 'U1\0']) {
      const result = await memory.remember({ scope: 'me', userId, authorId: userId, text: 'a fact' });
      assert.strictEqual(result.status, 'no-user', JSON.stringify(userId));
      assert.strictEqual((await memory.forget({ scope: 'me', userId, match: 'fact' })).status, 'no-user');
      assert.strictEqual(await memory.read('me', userId), '');
    }
    assert.deepStrictEqual(readdirSync(dir), []);
  });

  it('leaves no temp files behind after a write', async () => {
    await store().remember({ scope: 'team', userId: '', authorId: '', text: 'a fact' });

    assert.deepStrictEqual(readdirSync(dir), ['team.md']);
    assert.strictEqual(readFileSync(path.join(dir, 'team.md'), 'utf8'), '- a fact (2026-10-29)\n');
  });

  it('does not create the folder just to read', async () => {
    await store().read('team');

    assert.ok(!existsSync(path.join(dir, 'team.md')));
  });
});
