import assert from 'node:assert';
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { checkUploadPath, uploadToThread } from '../../agent/uploads.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'uploads-')));
const roots = [{ dir: root, writable: true }];
writeFileSync(path.join(root, 'report.csv'), 'a,b\n1,2\n');

describe('checkUploadPath', () => {
  it('allows a file inside a workspace, relative or absolute', () => {
    assert.deepStrictEqual(checkUploadPath(roots, 'report.csv'), {
      ok: true,
      path: path.join(root, 'report.csv'),
    });
    assert.strictEqual(checkUploadPath(roots, path.join(root, 'report.csv')).ok, true);
  });

  it('denies paths outside the workspaces', () => {
    for (const target of ['/etc/hosts', '../outside.txt', path.join(root, '..', 'x')]) {
      const result = checkUploadPath(roots, target);
      assert.strictEqual(result.ok, false, target);
      assert.match(result.error, /denied/);
    }
  });

  it('follows a symlink to a file outside the workspaces only when followSymlinks is on', () => {
    const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'uploads-outside-')));
    writeFileSync(path.join(outside, 'notes.txt'), 'notes');
    symlinkSync(outside, path.join(root, 'linked'));
    assert.strictEqual(checkUploadPath(roots, 'linked/notes.txt').ok, false);
    assert.strictEqual(checkUploadPath(roots, 'linked/notes.txt', { followSymlinks: true }).ok, true);
  });

  it('reports missing files and folders', () => {
    assert.match(checkUploadPath(roots, 'missing.png').error, /does not exist/);
    assert.match(checkUploadPath(roots, '.').error, /not a file/);
  });
});

describe('uploadToThread', () => {
  it('uploads into the current thread and returns the permalink', async () => {
    const calls = [];
    const client = {
      files: {
        uploadV2: async (args) => {
          calls.push(args);
          return { ok: true, files: [{ ok: true, files: [{ id: 'F1', permalink: 'https://slack.test/f/F1' }] }] };
        },
      },
    };
    const permalink = await uploadToThread({
      client,
      channelId: 'C1',
      threadTs: '1.2',
      file: Buffer.from('png'),
      filename: 'chart.png',
      altText: 'Jobs per team',
    });
    assert.strictEqual(permalink, 'https://slack.test/f/F1');
    assert.deepStrictEqual(calls, [
      {
        channel_id: 'C1',
        thread_ts: '1.2',
        file: Buffer.from('png'),
        filename: 'chart.png',
        alt_text: 'Jobs per team',
      },
    ]);
  });
});
