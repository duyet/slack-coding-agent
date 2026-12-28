import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  BOT_PREFIX,
  botNames,
  clampLines,
  createCliRunner,
  defaultWait,
  failAfterCleanup,
  requireSpawnRepo,
} from './coding-agents.js';
import { isInsideRoot } from './workspaces.js';

const TERMINAL_FLAVOR = 'com.superlogical.terminal.shell';
const CODING_AGENTS = ['claude', 'codex', 'grok', 'opencode', 'pi', 'gemini', 'cursor-agent'];
const BOT_LABEL = new RegExp(`^${BOT_PREFIX}[a-z0-9-]+$`);
const PASTE_SETTLE_MS = 500;
const UNSAFE_PASTE_CHARACTERS = /[^\P{Cc}\n\t]/gu;

/**
 * @typedef {import('./coding-agents.js').CodingAgent & { sessionId: string, label: string }} RexPane
 */

/**
 * @typedef {Object} RexProcess
 * @property {{ argv0?: string, invoked_path?: string, cwd?: string } | null} [foreground]
 * @property {{ exit_code: number } | null} [last_exit]
 */

/**
 * @param {string} bin
 * @returns {import('./coding-agents.js').CliRunner}
 */
export function createRexRunner(bin) {
  return createCliRunner(bin);
}

/**
 * @param {string} screen
 * @param {number} count
 * @returns {string} The last lines of a capture, with the long blank runs of full screen programs collapsed.
 */
function lastLines(screen, count) {
  return screen
    .replace(/^[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()
    .split('\n')
    .slice(-count)
    .join('\n');
}

/**
 * @param {import('./coding-agents.js').CliRunner} run
 * @param {string[]} roots - Only agents whose working directory is inside one of these are visible. Include the worktrees folder so spawned agents show up.
 * @param {string} worktreesDir - Folder where spawned agents get their git worktrees.
 * @param {{ kind?: string, wait?: (ms: number) => Promise<unknown>, git?: import('./coding-agents.js').CliRunner }} [options] - kind is the configured spawn kind, treated as a coding agent besides the known ones.
 * @returns {import('./coding-agents.js').CodingAgentClient}
 */
export function createRexClient(
  run,
  roots,
  worktreesDir,
  { kind: spawnKind = 'claude', wait = defaultWait, git = createCliRunner('git') } = {},
) {
  const agentNames = new Set([...CODING_AGENTS, path.basename(spawnKind)]);

  /** @param {string} dir */
  const inRoots = (dir) => roots.some((root) => isInsideRoot(root, dir));

  /**
   * @param {string} sessionId
   * @param {string} blockId
   * @param {string} method
   */
  async function callBlock(sessionId, blockId, method) {
    return JSON.parse(await run(['block', 'call', '-s', sessionId, '-b', blockId, method]));
  }

  /**
   * @param {{ session_id: string, label?: string }} session
   * @param {string} blockId
   * @returns {Promise<RexPane | null>} The pane, only if it holds a visible coding agent or an exited bot agent.
   */
  async function inspectBlock({ session_id: sessionId, label = '' }, blockId) {
    /** @type {RexProcess} */
    const { foreground, last_exit: lastExit } = await callBlock(sessionId, blockId, 'process');
    const pane = { paneId: blockId, sessionId, label };
    if (!foreground) {
      if (!lastExit || !BOT_LABEL.test(label)) return null;
      const cwd = path.join(worktreesDir, label);
      return existsSync(cwd) && inRoots(cwd) ? { ...pane, agent: spawnKind, status: 'exited', cwd, title: '' } : null;
    }
    const agent = [foreground.argv0, foreground.invoked_path]
      .map((value) => path.basename(value ?? '').replace(/^-/, ''))
      .find((name) => agentNames.has(name));
    const { cwd } = foreground;
    if (!agent || !cwd || !inRoots(cwd)) return null;
    const [{ records = [] }, { title = '' }] = await Promise.all([
      callBlock(sessionId, blockId, 'program_status'),
      callBlock(sessionId, blockId, 'title'),
    ]);
    const status = records.find((/** @type {{ id?: string }} */ record) => !record.id)?.state ?? 'unknown';
    return { ...pane, agent, status, cwd, title };
  }

  /**
   * @template T
   * @param {string} what
   * @param {() => Promise<T[]>} inspect
   * @returns {Promise<T[]>} Nothing, with a warning, for a session or block that cannot be inspected, such as one that just closed.
   */
  async function skipUnreadable(what, inspect) {
    try {
      return await inspect();
    } catch (e) {
      console.warn(`Skipping rex ${what}: ${/** @type {Error} */ (e).message}`);
      return [];
    }
  }

  /** @returns {Promise<RexPane[]>} */
  async function panes() {
    /** @type {{ sessions?: { session_id: string, label?: string }[] }} */
    const { sessions = [] } = JSON.parse(await run(['ls', '--json']));
    const perSession = await Promise.all(
      sessions.map((session) =>
        skipUnreadable(session.session_id, async () => {
          /** @type {{ blocks?: { block_id: string, flavor: string }[] }} */
          const { blocks = [] } = JSON.parse(await run(['block', 'ls', '-s', session.session_id, '--json']));
          const perBlock = await Promise.all(
            blocks
              .filter((block) => block.flavor === TERMINAL_FLAVOR)
              .map((block) =>
                skipUnreadable(block.block_id, async () => {
                  const pane = await inspectBlock(session, block.block_id);
                  return pane ? [pane] : [];
                }),
              ),
          );
          return perBlock.flat();
        }),
      ),
    );
    return perSession.flat();
  }

  /** @param {string} paneId */
  async function requirePane(paneId) {
    const pane = (await panes()).find((candidate) => candidate.paneId === paneId);
    if (!pane) throw new Error(`No rex agent ${paneId} in the configured workspaces`);
    return pane;
  }

  /** @param {string} paneId */
  async function requirePromptable(paneId) {
    const { status } = await requirePane(paneId);
    if (status === 'exited') throw new Error(`The agent in ${paneId} has exited and cannot be prompted`);
    if (status === 'blocked') {
      throw new Error(`The agent in ${paneId} is blocked waiting for a person, so Enter could accept a dialog`);
    }
  }

  async function listAgents() {
    return (await panes()).map(({ paneId, agent, status, cwd, title }) => ({ paneId, agent, status, cwd, title }));
  }

  /**
   * @param {string} paneId
   * @param {number} [lines]
   */
  async function readAgent(paneId, lines) {
    await requirePane(paneId);
    const screen = await run(['capture', '-s', paneId, '-b', paneId, '--trim', '--unwrap']);
    return lastLines(screen, clampLines(lines));
  }

  /**
   * @param {string} paneId
   * @param {string} text
   */
  async function promptAgent(paneId, text) {
    const safeText = text.replace(UNSAFE_PASTE_CHARACTERS, '');
    if (!safeText.trim()) throw new Error('The prompt is empty');
    await requirePromptable(paneId);
    const event = { block_id: paneId, event: { type: 'paste', payload: { text: safeText } } };
    await run(['api', 'call', '-s', paneId, 'block.event', JSON.stringify(event)]);
    await wait(PASTE_SETTLE_MS);
    await requirePromptable(paneId);
    await run(['send-key', '-s', paneId, '-b', paneId, 'enter']);
    return `Prompt submitted to ${paneId}`;
  }

  /**
   * @param {import('./coding-agents.js').SpawnRequest} request
   * @returns {Promise<import('./coding-agents.js').SpawnedAgent>}
   */
  async function spawnAgent({ repo, task, slug, kind = spawnKind, args = [] }) {
    const repoDir = requireSpawnRepo(repo, roots, worktreesDir);
    if (kind.startsWith('-')) throw new Error(`Agent kind ${kind} must not start with a dash`);
    if (task.startsWith('-')) throw new Error('The task must not start with a dash, or it is read as an option');
    const { label, branch } = botNames(slug);
    const worktree = path.join(worktreesDir, label);
    await git(['-C', repoDir, 'worktree', 'add', '-b', branch, worktree]);
    let output;
    try {
      output = await run(['new', label, '-c', worktree, '--keep-open', '--json', '--', kind, ...args, task]);
    } catch (e) {
      return failAfterCleanup(e, worktree, () => git(['-C', repoDir, 'worktree', 'remove', '--force', worktree]));
    }
    const created = JSON.parse(output);
    return {
      paneId: created.initial_windows[0].block_ids[0],
      workspaceId: created.session_id,
      branch,
      path: worktree,
    };
  }

  /** @param {string} paneId */
  async function removeWorktree(paneId) {
    const { sessionId, label, cwd } = await requirePane(paneId);
    const worktree = path.join(worktreesDir, label);
    if (!BOT_LABEL.test(label) || !isInsideRoot(worktree, cwd)) {
      throw new Error(`${paneId} is not a bot-spawned worktree`);
    }
    const commonDir = (await git(['-C', worktree, 'rev-parse', '--path-format=absolute', '--git-common-dir'])).trim();
    await run(['kill', sessionId]);
    await git(['-C', commonDir, 'worktree', 'remove', '--force', worktree]);
    return `Removed ${worktree}`;
  }

  return { listAgents, readAgent, promptAgent, spawnAgent, removeWorktree };
}
