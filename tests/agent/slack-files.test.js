import assert from 'node:assert';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, mock } from 'node:test';

import { downloadSlackFiles, removeExpiredAttachments, startAttachmentCleanup } from '../../agent/slack-files.js';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/**
 * @param {string | Buffer} body
 * @param {string} contentType
 * @param {number} [status]
 */
function respondWith(body, contentType, status = 200) {
  return mock.fn(async () => new Response(body, { status, headers: { 'content-type': contentType } }));
}

function freshDir() {
  return path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'slack-files-'))), 'C1-1700000000.000100');
}

const png = {
  id: 'F1',
  name: 'screenshot.png',
  mimetype: 'image/png',
  size: 4,
  mode: 'hosted',
  url_private: 'https://files.example.com/F1/screenshot.png',
  url_private_download: 'https://files.example.com/F1/download/screenshot.png',
};

describe('downloadSlackFiles', () => {
  it('downloads with the bot token and writes the bytes', async () => {
    const dir = freshDir();
    const fetch = respondWith(PNG_BYTES, 'image/png');
    const [saved] = await downloadSlackFiles({ files: [png], token: 'xoxb-test', dir, fetch });

    const [url, init] = fetch.mock.calls[0].arguments;
    assert.strictEqual(url, png.url_private_download);
    assert.strictEqual(new Headers(init.headers).get('authorization'), 'Bearer xoxb-test');
    assert.strictEqual(saved.name, 'screenshot.png');
    assert.ok(saved.path.startsWith(dir + path.sep));
    assert.deepStrictEqual(readFileSync(saved.path), PNG_BYTES);
  });

  it('keeps two files with the same name apart', async () => {
    const dir = freshDir();
    const fetch = respondWith('data', 'image/png');
    const saved = await downloadSlackFiles({
      files: [png, { ...png, id: 'F2' }],
      token: 'xoxb-test',
      dir,
      fetch,
    });
    assert.notStrictEqual(saved[0].path, saved[1].path);
    assert.strictEqual(readdirSync(dir).length, 2);
  });

  it('does not fetch a file that is already saved', async () => {
    const dir = freshDir();
    const fetch = respondWith(PNG_BYTES, 'image/png');
    const [first] = await downloadSlackFiles({ files: [png], token: 'xoxb-test', dir, fetch });
    const [second] = await downloadSlackFiles({ files: [png], token: 'xoxb-test', dir, fetch });
    assert.strictEqual(fetch.mock.callCount(), 1);
    assert.strictEqual(second.path, first.path);
    assert.deepStrictEqual(readFileSync(second.path), PNG_BYTES);
  });

  it('reports a login page instead of saving it', async () => {
    const dir = freshDir();
    const fetch = respondWith('<html>Sign in</html>', 'text/html; charset=utf-8');
    const [saved] = await downloadSlackFiles({ files: [png], token: 'xoxb-test', dir, fetch });
    assert.strictEqual(saved.path, undefined);
    assert.match(saved.error, /files:read/);
    assert.ok(!existsSync(dir) || readdirSync(dir).length === 0);
  });

  it('reports a failed response', async () => {
    const fetch = respondWith('nope', 'text/plain', 404);
    const [saved] = await downloadSlackFiles({ files: [png], token: 'xoxb-test', dir: freshDir(), fetch });
    assert.match(saved.error, /404/);
  });

  it('saves a file whose name tries to leave the folder inside the folder', async () => {
    const dir = freshDir();
    const fetch = respondWith('secret', 'text/plain');
    const [saved] = await downloadSlackFiles({
      files: [{ ...png, name: '../../etc/passwd', mimetype: 'text/plain' }],
      token: 'xoxb-test',
      dir,
      fetch,
    });
    assert.strictEqual(path.dirname(saved.path), dir);
    assert.strictEqual(readFileSync(saved.path, 'utf8'), 'secret');
  });

  it('skips deleted, external and oversized files without fetching them', async () => {
    const fetch = respondWith('data', 'image/png');
    const saved = await downloadSlackFiles({
      files: [
        { ...png, id: 'F3', mode: 'tombstone' },
        { ...png, id: 'F4', mode: 'external', is_external: true },
        { ...png, id: 'F5', size: 500 * 1024 * 1024 },
      ],
      token: 'xoxb-test',
      dir: freshDir(),
      fetch,
    });
    assert.strictEqual(fetch.mock.callCount(), 0);
    for (const file of saved) assert.ok(file.error, `${file.name} has an error`);
  });
});

describe('removeExpiredAttachments', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const now = new Date('2026-10-29T00:00:00Z');

  /** @param {string} dir @param {number} ageDays */
  function makeFolder(dir, ageDays) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'F1-a.png'), 'x');
    const when = new Date(now.getTime() - ageDays * DAY_MS);
    utimesSync(dir, when, when);
  }

  function freshRoot() {
    return path.join(realpathSync(mkdtempSync(path.join(os.tmpdir(), 'slack-files-root-'))), '.slack-files');
  }

  it('removes message folders older than the retention and keeps newer ones', () => {
    const root = freshRoot();
    makeFolder(path.join(root, 'C1-1.000'), 8);
    makeFolder(path.join(root, 'C1-2.000'), 6);
    const removed = removeExpiredAttachments({ root, retentionDays: 7, now });
    assert.deepStrictEqual(readdirSync(root), ['C1-2.000']);
    assert.strictEqual(removed, 1);
  });

  it('does nothing when the folder does not exist', () => {
    assert.strictEqual(removeExpiredAttachments({ root: freshRoot(), retentionDays: 7, now }), 0);
  });

  it('never deletes anything outside the root, even through a symlink or a loose file', () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'slack-files-outside-')));
    const root = path.join(base, '.slack-files');
    const outside = path.join(base, 'important');
    makeFolder(outside, 30);
    makeFolder(path.join(root, 'C1-1.000'), 30);
    symlinkSync(outside, path.join(root, 'link'));
    writeFileSync(path.join(root, 'notes.txt'), 'keep');
    const old = new Date(now.getTime() - 30 * DAY_MS);
    utimesSync(path.join(root, 'notes.txt'), old, old);

    removeExpiredAttachments({ root, retentionDays: 7, now });

    assert.ok(existsSync(path.join(outside, 'F1-a.png')));
    assert.ok(existsSync(path.join(root, 'notes.txt')));
    assert.ok(!existsSync(path.join(root, 'C1-1.000')));
  });
});

describe('startAttachmentCleanup', () => {
  it('cleans at startup and then every day using the configured retention', (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'slack-files-cleanup-')));
    const configFile = path.join(base, 'config.json');
    writeFileSync(configFile, JSON.stringify({ workspacesDir: 'workspaces', files: { retentionDays: 1 } }));
    const previous = process.env.AGENT_CONFIG;
    process.env.AGENT_CONFIG = configFile;
    t.after(() => {
      if (previous === undefined) delete process.env.AGENT_CONFIG;
      else process.env.AGENT_CONFIG = previous;
    });
    const root = path.join(base, 'workspaces', '.slack-files');
    const age = (name, days) => {
      const dir = path.join(root, name);
      mkdirSync(dir, { recursive: true });
      const when = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      utimesSync(dir, when, when);
    };
    age('C1-1.000', 3);

    const stop = startAttachmentCleanup({ error() {} });
    assert.deepStrictEqual(readdirSync(root), []);

    age('C1-2.000', 3);
    t.mock.timers.tick(24 * 60 * 60 * 1000);
    assert.deepStrictEqual(readdirSync(root), []);

    stop();
    age('C1-3.000', 3);
    t.mock.timers.tick(24 * 60 * 60 * 1000);
    assert.deepStrictEqual(readdirSync(root), ['C1-3.000']);
  });
});
