import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HTTPS_URL_PATTERN = /^https:\/\/[^\s]+$/;
const CLONE_TIMEOUT_MS = 120_000;
const PATH_INPUT_KEYS = ['file_path', 'path', 'notebook_path'];
const GLOB_INPUT_KEYS = { Glob: ['pattern'], Grep: ['glob'] };
const WRITE_TOOL_NAMES = new Set(['Edit', 'Write', 'NotebookEdit']);

/**
 * @typedef {Object} Root
 * @property {string} dir - Absolute real path of the folder.
 * @property {boolean} writable - Whether Edit and Write may change files inside.
 */

/**
 * @typedef {Object} AccessOptions
 * @property {boolean} [followSymlinks] - Also allow reads whose path, as written, is inside a root even when a symlink leads outside it.
 */

/**
 * @param {string} dir - Absolute folder for cloned repos.
 * @returns {string}
 */
export function getWorkspacesRoot(dir) {
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

/**
 * @param {Record<string, string>} repos - Local repo name to path.
 * @returns {Record<string, string>} Repos that exist, with real paths.
 */
export function resolveLocalRepos(repos) {
  return Object.fromEntries(
    Object.entries(repos)
      .filter(([, dir]) => existsSync(dir) && statSync(dir).isDirectory())
      .map(([name, dir]) => [name, realpathSync(dir)]),
  );
}

/**
 * @param {string} root
 * @param {Record<string, string>} [localRepos]
 * @param {Record<string, string>} [readOnlyRepos]
 * @returns {string[]} One line per workspace, cloned ones by name and local ones with their path, read-only ones marked.
 */
export function listWorkspaces(root, localRepos = {}, readOnlyRepos = {}) {
  const cloned = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && NAME_PATTERN.test(entry.name))
    .map((entry) => entry.name);
  const local = Object.entries(localRepos).map(([name, dir]) => `${name} (${dir})`);
  const readOnly = Object.entries(readOnlyRepos).map(([name, dir]) => `${name} (${dir}, read-only)`);
  return [...cloned, ...local, ...readOnly].sort();
}

/**
 * @param {string} url
 * @returns {string}
 */
export function repoNameFromUrl(url) {
  const last = new URL(url).pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  const name = last.replace(/\.git$/, '');
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`Cannot derive a workspace name from ${url}`);
  }
  return name;
}

/**
 * @param {string} root
 * @param {string} name
 * @returns {string}
 */
export function resolveWorkspacePath(root, name) {
  if (!NAME_PATTERN.test(name)) {
    throw new Error(`Invalid workspace name: ${name}`);
  }
  const target = path.join(root, name);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new Error(`Workspace not found: ${name}`);
  }
  return target;
}

/**
 * @param {string} root
 * @param {string} url - An https git URL.
 * @param {string} [name] - Folder name, derived from the URL when omitted.
 * @returns {Promise<string>} The workspace name.
 */
export async function addWorkspace(root, url, name = undefined) {
  if (!HTTPS_URL_PATTERN.test(url)) {
    throw new Error('Only https git URLs are supported');
  }
  const workspaceName = name ?? repoNameFromUrl(url);
  if (!NAME_PATTERN.test(workspaceName)) {
    throw new Error(`Invalid workspace name: ${workspaceName}`);
  }
  const target = path.join(root, workspaceName);
  if (existsSync(target)) {
    throw new Error(`Workspace already exists: ${workspaceName}`);
  }
  await execFileAsync('git', ['clone', '--', url, target], {
    timeout: CLONE_TIMEOUT_MS,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return workspaceName;
}

/**
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
export function isInsideRoot(root, target) {
  let existing = path.resolve(root, target);
  const missing = [];
  while (!existsSync(existing)) {
    missing.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  const resolved = path.join(realpathSync(existing), ...missing);
  const relative = path.relative(root, resolved);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * @param {string} root
 * @param {string} absolute - An absolute path, not resolved through symlinks.
 * @returns {boolean}
 */
function isLexicallyInside(root, absolute) {
  const relative = path.relative(root, absolute);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * @param {Root[]} roots - The first root is the working directory that relative paths resolve against.
 * @param {string} target
 * @param {AccessOptions} [options]
 * @returns {boolean}
 */
export function isReadable(roots, target, { followSymlinks = false } = {}) {
  const absolute = path.resolve(roots[0].dir, target);
  if (roots.some(({ dir }) => isInsideRoot(dir, absolute))) return true;
  return followSymlinks && roots.some(({ dir }) => isLexicallyInside(dir, absolute));
}

/**
 * Writes are judged by the real location only, so a symlink can never grant write access.
 * @param {Root[]} roots - The first root is the working directory that relative paths resolve against.
 * @param {string} target
 * @returns {boolean}
 */
export function isWritable(roots, target) {
  const absolute = path.resolve(roots[0].dir, target);
  return roots.some(({ dir, writable }) => writable && isInsideRoot(dir, absolute));
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function hasParentSegment(value) {
  return value.split(/[\\/]/).includes('..');
}

/**
 * Build a PreToolUse hook that denies file tool calls reaching outside the allowed roots, and writes into read-only ones.
 * @param {Root[]} roots - The first root is the working directory.
 * @param {AccessOptions} [options]
 * @returns {import('@anthropic-ai/claude-agent-sdk').HookCallback}
 */
export function createPathGuard(roots, options = {}) {
  const readableDirs = roots.map(({ dir }) => dir).join(', ');
  const writableDirs = roots
    .filter(({ writable }) => writable)
    .map(({ dir }) => dir)
    .join(', ');
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const toolInput = /** @type {Record<string, unknown>} */ (input.tool_input ?? {});
    const writing = WRITE_TOOL_NAMES.has(input.tool_name);
    /** @param {string} target */
    const allowed = (target) => (writing ? isWritable(roots, target) : isReadable(roots, target, options));

    const escapingPath = PATH_INPUT_KEYS.some((key) => {
      const value = toolInput[key];
      return typeof value === 'string' && (hasParentSegment(value) || !allowed(value));
    });
    const globKeys = /** @type {Record<string, string[]>} */ (GLOB_INPUT_KEYS)[input.tool_name] ?? [];
    const escapingPattern = globKeys.some((key) => {
      const value = toolInput[key];
      return typeof value === 'string' && (path.isAbsolute(value) || hasParentSegment(value));
    });

    if (!escapingPath && !escapingPattern) return {};
    const reason = writing
      ? `Writes are limited to the writable workspaces: ${writableDirs}. Read-only folders and paths outside the workspaces cannot be changed.`
      : `File access is limited to the workspaces: ${readableDirs}.`;
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    };
  };
}
