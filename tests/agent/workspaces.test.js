import assert from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  addWorkspace,
  createPathGuard,
  isInsideRoot,
  isReadable,
  isWritable,
  listWorkspaces,
  repoNameFromUrl,
  resolveLocalRepos,
  resolveWorkspacePath,
} from '../../agent/workspaces.js';

describe('workspaces', () => {
  let root;
  let outside;

  beforeEach(() => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'workspaces-test-')));
    root = path.join(base, 'workspaces');
    outside = path.join(base, 'outside');
    mkdirSync(path.join(root, 'repo-a'), { recursive: true });
    mkdirSync(path.join(root, 'repo-b'));
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret.txt'), 'secret');
  });

  afterEach(() => {
    rmSync(path.dirname(root), { recursive: true, force: true });
  });

  describe('listWorkspaces', () => {
    it('lists only directories, sorted', () => {
      writeFileSync(path.join(root, 'notes.txt'), 'not a repo');
      assert.deepStrictEqual(listWorkspaces(root), ['repo-a', 'repo-b']);
    });

    it('lists local repos with their path next to cloned ones', () => {
      assert.deepStrictEqual(listWorkspaces(root, { mine: outside }), ['mine (' + outside + ')', 'repo-a', 'repo-b']);
    });

    it('marks read-only folders so the agent does not try to edit them', () => {
      assert.deepStrictEqual(listWorkspaces(root, {}, { docs: outside }), [
        `docs (${outside}, read-only)`,
        'repo-a',
        'repo-b',
      ]);
    });
  });

  describe('resolveLocalRepos', () => {
    it('drops repos whose folder does not exist', () => {
      assert.deepStrictEqual(resolveLocalRepos({ here: outside, gone: path.join(outside, 'nope') }), { here: outside });
    });
  });

  describe('isReadable and isWritable', () => {
    /** @param {string} dir @param {boolean} writable */
    const rootOf = (dir, writable) => ({ dir, writable });

    it('allows absolute paths in a local repo and resolves relative ones against the first root', () => {
      const roots = [rootOf(root, true), rootOf(outside, true)];
      assert.strictEqual(isReadable(roots, path.join(outside, 'secret.txt')), true);
      assert.strictEqual(isReadable(roots, 'repo-a/index.js'), true);
      assert.strictEqual(isWritable(roots, path.join(outside, 'secret.txt')), true);
    });

    it('still blocks paths outside every root', () => {
      const roots = [rootOf(root, true), rootOf(path.join(outside, 'sub'), true)];
      assert.strictEqual(isReadable(roots, path.join(outside, 'secret.txt')), false);
      assert.strictEqual(isWritable(roots, path.join(outside, 'secret.txt')), false);
    });

    it('reads a read-only root but never writes it', () => {
      const roots = [rootOf(root, true), rootOf(outside, false)];
      assert.strictEqual(isReadable(roots, path.join(outside, 'secret.txt')), true);
      assert.strictEqual(isWritable(roots, path.join(outside, 'secret.txt')), false);
      assert.strictEqual(isWritable(roots, path.join(outside, 'new.txt')), false);
    });

    it('writes into a writable root nested in a read-only one', () => {
      const roots = [rootOf(root, true), rootOf(outside, false), rootOf(path.join(outside, 'sub'), true)];
      assert.strictEqual(isWritable(roots, path.join(outside, 'sub', 'new.txt')), true);
      assert.strictEqual(isWritable(roots, path.join(outside, 'other.txt')), false);
    });

    describe('with a symlink inside a root that points outside', () => {
      beforeEach(() => {
        symlinkSync(outside, path.join(root, 'repo-a', 'link'));
      });

      it('denies reads through it by default', () => {
        assert.strictEqual(isReadable([rootOf(root, true)], 'repo-a/link/secret.txt'), false);
        assert.strictEqual(
          isReadable([rootOf(root, true)], 'repo-a/link/secret.txt', { followSymlinks: false }),
          false,
        );
      });

      it('allows reads through it when followSymlinks is on', () => {
        assert.strictEqual(isReadable([rootOf(root, true)], 'repo-a/link/secret.txt', { followSymlinks: true }), true);
        assert.strictEqual(isReadable([rootOf(root, true)], 'repo-a/link', { followSymlinks: true }), true);
      });

      it('never allows writes through it, whether the target is outside or read-only', () => {
        assert.strictEqual(isWritable([rootOf(root, true)], 'repo-a/link/secret.txt'), false);
        assert.strictEqual(isWritable([rootOf(root, true)], 'repo-a/link/new.txt'), false);
        assert.strictEqual(isWritable([rootOf(root, true), rootOf(outside, false)], 'repo-a/link/secret.txt'), false);
      });

      it('allows writes through it when the real target is in a writable root', () => {
        assert.strictEqual(isWritable([rootOf(root, true), rootOf(outside, true)], 'repo-a/link/secret.txt'), true);
      });

      it('still blocks a path that is outside both as written and as resolved', () => {
        assert.strictEqual(
          isReadable([rootOf(root, true)], path.join(outside, 'secret.txt'), { followSymlinks: true }),
          false,
        );
      });
    });
  });

  describe('repoNameFromUrl', () => {
    it('strips .git and trailing slashes', () => {
      assert.strictEqual(repoNameFromUrl('https://example.com/org/my-repo.git'), 'my-repo');
      assert.strictEqual(repoNameFromUrl('https://example.com/org/my-repo/'), 'my-repo');
    });

    it('rejects URLs without a usable name', () => {
      assert.throws(() => repoNameFromUrl('https://example.com/'), /Cannot derive/);
    });
  });

  describe('resolveWorkspacePath', () => {
    it('resolves an existing workspace', () => {
      assert.strictEqual(resolveWorkspacePath(root, 'repo-a'), path.join(root, 'repo-a'));
    });

    it('rejects traversal and unknown names', () => {
      assert.throws(() => resolveWorkspacePath(root, '../outside'), /Invalid workspace name/);
      assert.throws(() => resolveWorkspacePath(root, '..'), /Invalid workspace name/);
      assert.throws(() => resolveWorkspacePath(root, 'missing'), /Workspace not found/);
    });
  });

  describe('addWorkspace', () => {
    it('rejects non-https URLs so git cannot use other transports', async () => {
      await assert.rejects(addWorkspace(root, 'git@example.com:org/repo.git'), /Only https/);
      await assert.rejects(addWorkspace(root, 'file:///etc'), /Only https/);
      await assert.rejects(addWorkspace(root, 'ext::sh -c id'), /Only https/);
    });

    it('rejects folder names that escape the root', async () => {
      await assert.rejects(addWorkspace(root, 'https://example.com/org/repo.git', '../evil'), /Invalid workspace name/);
    });

    it('does not overwrite an existing workspace', async () => {
      await assert.rejects(addWorkspace(root, 'https://example.com/org/repo-a.git'), /already exists/);
    });
  });

  describe('isInsideRoot', () => {
    it('allows the root, workspace files and files not created yet', () => {
      assert.strictEqual(isInsideRoot(root, root), true);
      assert.strictEqual(isInsideRoot(root, 'repo-a/src/index.js'), true);
      assert.strictEqual(isInsideRoot(root, path.join(root, 'repo-a', 'new-file.js')), true);
    });

    it('blocks parent traversal and absolute paths elsewhere', () => {
      assert.strictEqual(isInsideRoot(root, '../outside/secret.txt'), false);
      assert.strictEqual(isInsideRoot(root, path.join(outside, 'secret.txt')), false);
    });

    it('blocks a symlink inside a workspace that points outside', () => {
      symlinkSync(outside, path.join(root, 'repo-a', 'link'));
      assert.strictEqual(isInsideRoot(root, 'repo-a/link/secret.txt'), false);
    });
  });

  describe('createPathGuard', () => {
    /** @param {string} toolName @param {Record<string, unknown>} toolInput @param {import('../../agent/workspaces.js').Root[]} [roots] @param {import('../../agent/workspaces.js').AccessOptions} [options] */
    const run = (toolName, toolInput, roots = [{ dir: root, writable: true }], options = {}) =>
      createPathGuard(roots, options)(
        { hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput },
        undefined,
        {
          signal: new AbortController().signal,
        },
      );

    it('denies a path that climbs out of a symlink with ..', async () => {
      symlinkSync(path.join(outside, 'sub'), path.join(root, 'repo-a', 'link'));
      const result = await run('Read', { file_path: 'repo-a/link/../secret.txt' }, [{ dir: root, writable: true }], {
        followSymlinks: true,
      });
      assert.strictEqual(result.hookSpecificOutput?.permissionDecision, 'deny');
    });

    it('allows file tools inside a workspace', async () => {
      assert.deepStrictEqual(await run('Read', { file_path: path.join(root, 'repo-a', 'index.js') }), {});
      assert.deepStrictEqual(await run('Grep', { pattern: 'TODO', path: 'repo-a' }), {});
      assert.deepStrictEqual(await run('Glob', { pattern: 'repo-a/**/*.js' }), {});
    });

    it('denies Read, Write and Edit outside the root', async () => {
      for (const tool of ['Read', 'Write', 'Edit']) {
        const result = await run(tool, { file_path: path.join(outside, 'secret.txt') });
        assert.strictEqual(result.hookSpecificOutput.permissionDecision, 'deny');
      }
    });

    it('denies Glob patterns that are absolute or climb out with ..', async () => {
      assert.strictEqual((await run('Glob', { pattern: '/etc/*' })).hookSpecificOutput.permissionDecision, 'deny');
      assert.strictEqual((await run('Glob', { pattern: '../**/*' })).hookSpecificOutput.permissionDecision, 'deny');
      assert.strictEqual(
        (await run('Grep', { pattern: 'x', glob: '../outside/*' })).hookSpecificOutput.permissionDecision,
        'deny',
      );
    });

    it('lets Read, Glob and Grep into a read-only root but denies Edit, Write and NotebookEdit there', async () => {
      const roots = [
        { dir: root, writable: true },
        { dir: outside, writable: false },
      ];
      const file = path.join(outside, 'secret.txt');
      assert.deepStrictEqual(await run('Read', { file_path: file }, roots), {});
      assert.deepStrictEqual(await run('Grep', { pattern: 'x', path: outside }, roots), {});
      for (const tool of ['Edit', 'Write']) {
        const result = await run(tool, { file_path: file }, roots);
        assert.strictEqual(result.hookSpecificOutput.permissionDecision, 'deny', tool);
        assert.match(result.hookSpecificOutput.permissionDecisionReason, /Writes are limited/);
      }
      const notebook = await run('NotebookEdit', { notebook_path: file }, roots);
      assert.strictEqual(notebook.hookSpecificOutput.permissionDecision, 'deny');
      assert.deepStrictEqual(await run('Write', { file_path: path.join(root, 'repo-a', 'new.js') }, roots), {});
    });

    it('follows a symlink out of a workspace for reads only when followSymlinks is on', async () => {
      symlinkSync(outside, path.join(root, 'repo-a', 'link'));
      const roots = [{ dir: root, writable: true }];
      const file = { file_path: path.join(root, 'repo-a', 'link', 'secret.txt') };
      assert.strictEqual((await run('Read', file, roots)).hookSpecificOutput.permissionDecision, 'deny');
      assert.deepStrictEqual(await run('Read', file, roots, { followSymlinks: true }), {});
      assert.strictEqual(
        (await run('Write', file, roots, { followSymlinks: true })).hookSpecificOutput.permissionDecision,
        'deny',
      );
    });

    it('does not treat a Grep regex as a path', async () => {
      assert.deepStrictEqual(await run('Grep', { pattern: '\\.\\./foo' }), {});
    });
  });
});
