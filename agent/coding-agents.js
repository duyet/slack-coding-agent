import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { isInsideRoot } from './workspaces.js';

const execFileAsync = promisify(execFile);

const CLI_TIMEOUT_MS = 30_000;
const BOT_BRANCH_PREFIX = 'bot/';
const MAX_SLUG_LENGTH = 40;
const DEFAULT_READ_LINES = 80;
const MAX_READ_LINES = 400;

export const BOT_PREFIX = 'bot-';

/**
 * @typedef {Object} CodingAgent
 * @property {string} paneId
 * @property {string} agent
 * @property {string} status
 * @property {string} cwd
 * @property {string} title
 */

/**
 * @typedef {Object} CliRunOptions
 * @property {number} [timeoutMs]
 */

/**
 * @typedef {(args: string[], options?: CliRunOptions) => Promise<string>} CliRunner
 */

/**
 * @typedef {Object} SpawnRequest
 * @property {string} repo - Absolute path of a repo inside a workspace.
 * @property {string} task - The prompt submitted to the new agent.
 * @property {string} slug - Short name for the task, turned into the worktree label and branch.
 * @property {string} [kind] - Agent kind to start, such as claude.
 * @property {string[]} [args] - Extra arguments for the agent command.
 */

/**
 * @typedef {Object} SpawnedAgent
 * @property {string} paneId
 * @property {string} workspaceId
 * @property {string} branch
 * @property {string} path
 */

/**
 * @typedef {Object} CodingAgentClient
 * @property {() => Promise<CodingAgent[]>} listAgents
 * @property {(paneId: string, lines?: number) => Promise<string>} readAgent
 * @property {(paneId: string, text: string) => Promise<string>} promptAgent
 * @property {(request: SpawnRequest) => Promise<SpawnedAgent>} spawnAgent
 * @property {(paneId: string) => Promise<string>} removeWorktree
 */

/**
 * @param {string} bin
 * @returns {CliRunner}
 */
export function createCliRunner(bin) {
  return async (args, options = {}) => {
    const { stdout } = await execFileAsync(bin, args, {
      timeout: options.timeoutMs ?? CLI_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  };
}

/** @param {number} ms */
export function defaultWait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * @param {number} [lines]
 * @returns {number}
 */
export function clampLines(lines = DEFAULT_READ_LINES) {
  return Math.min(Math.max(1, Math.floor(lines)), MAX_READ_LINES);
}

/**
 * @param {string} slug
 * @returns {string}
 */
function sanitizeSlug(slug) {
  const clean = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, '');
  return clean || 'task';
}

/**
 * @param {string} slug
 * @returns {{ label: string, branch: string }} A unique worktree label and branch for a bot-spawned agent.
 */
export function botNames(slug) {
  const name = `${sanitizeSlug(slug)}-${Date.now().toString(36).slice(-5)}`;
  return { label: `${BOT_PREFIX}${name}`, branch: `${BOT_BRANCH_PREFIX}${name}` };
}

/**
 * @param {string} repo
 * @param {string[]} roots
 * @param {string} worktreesDir
 * @returns {string} The absolute repo path, if an agent may be spawned from it.
 */
export function requireSpawnRepo(repo, roots, worktreesDir) {
  const repoDir = path.resolve(repo);
  const inWorkspace = roots.some((root) => isInsideRoot(root, repoDir));
  if (!inWorkspace || isInsideRoot(worktreesDir, repoDir)) {
    throw new Error(`${repo} is not inside a configured workspace`);
  }
  return repoDir;
}

/**
 * @param {unknown} error - Why the spawn failed.
 * @param {string} worktree - Names the worktree in the message if removing it fails too.
 * @param {() => Promise<unknown>} cleanup
 * @returns {Promise<never>}
 */
export async function failAfterCleanup(error, worktree, cleanup) {
  const failure = /** @type {Error} */ (error);
  try {
    await cleanup();
  } catch (cleanupError) {
    const { message } = /** @type {Error} */ (cleanupError);
    throw new Error(`${failure.message}; removing worktree ${worktree} also failed: ${message}`, { cause: failure });
  }
  throw failure;
}
