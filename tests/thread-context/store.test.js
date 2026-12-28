import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { SessionStore } from '../../thread-context/store.js';

describe('SessionStore', () => {
  let store;

  beforeEach(() => {
    store = new SessionStore();
  });

  it('stores and retrieves a session', () => {
    store.setSession('C1', 'T1', 'sid-abc');
    assert.strictEqual(store.getSession('C1', 'T1'), 'sid-abc');
  });

  it('returns null for missing key', () => {
    assert.strictEqual(store.getSession('C1', 'T99'), null);
  });

  it('keeps different threads independent', () => {
    store.setSession('C1', 'T1', 'sid-1');
    store.setSession('C1', 'T2', 'sid-2');
    assert.strictEqual(store.getSession('C1', 'T1'), 'sid-1');
    assert.strictEqual(store.getSession('C1', 'T2'), 'sid-2');
  });

  it('expires entries after TTL', async () => {
    const shortStore = new SessionStore(0);
    shortStore.setSession('C1', 'T1', 'sid-abc');
    // Need a tiny delay to ensure Date.now() advances past the stored timestamp
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.strictEqual(shortStore.getSession('C1', 'T1'), null);
  });

  it('evicts oldest entries when max is exceeded', () => {
    const smallStore = new SessionStore(86400, 2);
    smallStore.setSession('C1', 'T1', 'sid-1');
    smallStore.setSession('C1', 'T2', 'sid-2');
    smallStore.setSession('C1', 'T3', 'sid-3');
    assert.strictEqual(smallStore.getSession('C1', 'T1'), null);
    assert.strictEqual(smallStore.getSession('C1', 'T2'), 'sid-2');
    assert.strictEqual(smallStore.getSession('C1', 'T3'), 'sid-3');
  });

  it('overwrites existing key', () => {
    store.setSession('C1', 'T1', 'sid-old');
    store.setSession('C1', 'T1', 'sid-new');
    assert.strictEqual(store.getSession('C1', 'T1'), 'sid-new');
  });
});

function mkdirSyncFor(file) {
  mkdirSync(path.dirname(file), { recursive: true });
}

describe('SessionStore persistence', () => {
  let dir;
  let file;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sessions-test-'));
    file = path.join(dir, 'nested', 'sessions.json');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives a new store the sessions an earlier store saved', () => {
    new SessionStore(86400, 1000, file).setSession('C1', 'T1', 'sid-abc');
    const restarted = new SessionStore(86400, 1000, file);
    assert.strictEqual(restarted.getSession('C1', 'T1'), 'sid-abc');
  });

  it('keeps the latest id for a thread across a restart', () => {
    const store = new SessionStore(86400, 1000, file);
    store.setSession('C1', 'T1', 'sid-old');
    store.setSession('C1', 'T1', 'sid-new');
    assert.strictEqual(new SessionStore(86400, 1000, file).getSession('C1', 'T1'), 'sid-new');
  });

  it('drops entries that expired while the bot was down', () => {
    const day = 86400 * 1000;
    mkdirSyncFor(file);
    writeFileSync(
      file,
      JSON.stringify({
        'C1:old': { sessionId: 'sid-old', timestamp: Date.now() - 2 * day },
        'C1:new': { sessionId: 'sid-new', timestamp: Date.now() },
      }),
    );
    const restarted = new SessionStore(86400, 1000, file);
    assert.strictEqual(restarted.getSession('C1', 'old'), null);
    assert.strictEqual(restarted.getSession('C1', 'new'), 'sid-new');
    restarted.setSession('C1', 'other', 'sid-other');
    assert.strictEqual(new SessionStore(86400, 1000, file).getSession('C1', 'old'), null);
  });

  it('applies the max entries limit to what it loads', () => {
    const now = Date.now();
    mkdirSyncFor(file);
    writeFileSync(
      file,
      JSON.stringify({
        'C1:T1': { sessionId: 'sid-1', timestamp: now - 3000 },
        'C1:T2': { sessionId: 'sid-2', timestamp: now - 2000 },
        'C1:T3': { sessionId: 'sid-3', timestamp: now - 1000 },
      }),
    );
    const restarted = new SessionStore(86400, 2, file);
    assert.strictEqual(restarted.getSession('C1', 'T1'), null);
    assert.strictEqual(restarted.getSession('C1', 'T2'), 'sid-2');
    assert.strictEqual(restarted.getSession('C1', 'T3'), 'sid-3');
  });

  it('starts empty and creates the file when it is missing', () => {
    const store = new SessionStore(86400, 1000, file);
    assert.strictEqual(store.getSession('C1', 'T1'), null);
    store.setSession('C1', 'T1', 'sid-abc');
    assert.ok(existsSync(file));
  });

  it('starts empty when the file is corrupt and replaces it on the next save', () => {
    mkdirSyncFor(file);
    writeFileSync(file, '{not json');
    const store = new SessionStore(86400, 1000, file);
    assert.strictEqual(store.getSession('C1', 'T1'), null);
    store.setSession('C1', 'T1', 'sid-abc');
    assert.strictEqual(new SessionStore(86400, 1000, file).getSession('C1', 'T1'), 'sid-abc');
  });

  it('skips entries with the wrong shape and keeps the valid ones', () => {
    mkdirSyncFor(file);
    writeFileSync(
      file,
      JSON.stringify({
        'C1:bad': { sessionId: 42, timestamp: Date.now() },
        'C1:null': null,
        'C1:good': { sessionId: 'sid-good', timestamp: Date.now() },
      }),
    );
    const restarted = new SessionStore(86400, 1000, file);
    assert.strictEqual(restarted.getSession('C1', 'bad'), null);
    assert.strictEqual(restarted.getSession('C1', 'null'), null);
    assert.strictEqual(restarted.getSession('C1', 'good'), 'sid-good');
  });

  it('leaves no temporary file behind after a save', () => {
    new SessionStore(86400, 1000, file).setSession('C1', 'T1', 'sid-abc');
    assert.deepStrictEqual(readdirSync(path.dirname(file)), ['sessions.json']);
  });
});
