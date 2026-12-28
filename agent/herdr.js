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

const AGENT_START_TIMEOUT_MS = 60_000;
const AGENT_START_RUN_TIMEOUT_MS = 70_000;
const PANE_READY_ATTEMPTS = 15;
const PANE_READY_DELAY_MS = 1_000;

/**
 * @param {string} bin
 * @returns {import('./coding-agents.js').CliRunner}
 */
export function createHerdrRunner(bin) {
  return createCliRunner(bin);
}

/**
 * @param {unknown} error
 * @returns {boolean} Whether herdr refused because the new pane has no shell prompt yet.
 */
function isPaneNotReady(error) {
  const failure = /** @type {{ stderr?: string, message?: string }} */ (error);
  return String(failure?.stderr ?? failure?.message ?? '').includes('agent_pane_busy');
}

/**
 * @param {import('./coding-agents.js').CliRunner} run
 * @param {string[]} roots - Only agents whose working directory is inside one of these are visible. Include the worktrees folder so spawned agents show up.
 * @param {string} [worktreesDir] - Folder where herdr keeps worktrees. Needed to spawn and remove them.
 * @param {{ wait?: (ms: number) => Promise<void> }} [options]
 */
export function createHerdrClient(run, roots, worktreesDir, { wait = defaultWait } = {}) {
  /** @returns {Promise<any[]>} */
  async function visibleAgents() {
    const output = JSON.parse(await run(['agent', 'list']));
    /** @type {any[]} */
    const agents = output.result?.agents ?? [];
    return agents.filter(
      (agent) => typeof agent.cwd === 'string' && roots.some((root) => isInsideRoot(root, agent.cwd)),
    );
  }

  /** @returns {Promise<import('./coding-agents.js').CodingAgent[]>} */
  async function listAgents() {
    return (await visibleAgents()).map((agent) => ({
      paneId: agent.pane_id,
      agent: agent.agent,
      status: agent.agent_status,
      cwd: agent.cwd,
      title: agent.terminal_title_stripped ?? '',
    }));
  }

  /** @param {string} paneId */
  async function requireVisible(paneId) {
    const agents = await listAgents();
    if (!agents.some((agent) => agent.paneId === paneId)) {
      throw new Error(`No herdr agent ${paneId} in the configured workspaces`);
    }
  }

  /**
   * @param {string} paneId
   * @param {number} [lines]
   */
  async function readAgent(paneId, lines) {
    await requireVisible(paneId);
    return run(['agent', 'read', paneId, '--lines', String(clampLines(lines)), '--format', 'text']);
  }

  /**
   * @param {string} paneId
   * @param {string} text
   */
  async function promptAgent(paneId, text) {
    await requireVisible(paneId);
    return run(['agent', 'prompt', paneId, text]);
  }

  /** @param {string} workspaceId */
  function removeWorkspace(workspaceId) {
    return run(['worktree', 'remove', '--workspace', workspaceId, '--force']);
  }

  /**
   * @param {import('./coding-agents.js').SpawnRequest} request
   * @returns {Promise<import('./coding-agents.js').SpawnedAgent>}
   */
  async function spawnAgent({ repo, task, slug, kind = 'claude', args = [] }) {
    if (!worktreesDir) throw new Error('herdr worktreesDir is not configured');
    const repoDir = requireSpawnRepo(repo, roots, worktreesDir);
    const { label, branch } = botNames(slug);
    const created = JSON.parse(
      await run(['worktree', 'create', '--cwd', repoDir, '--branch', branch, '--label', label, '--no-focus']),
    ).result;
    const paneId = created.root_pane.pane_id;
    const workspaceId = created.workspace.workspace_id;
    try {
      for (let attempt = 1; ; attempt++) {
        try {
          await run(
            [
              'agent',
              'start',
              label,
              '--kind',
              kind,
              '--pane',
              paneId,
              '--timeout',
              String(AGENT_START_TIMEOUT_MS),
              ...(args.length ? ['--', ...args] : []),
            ],
            { timeoutMs: AGENT_START_RUN_TIMEOUT_MS },
          );
          break;
        } catch (error) {
          if (attempt >= PANE_READY_ATTEMPTS || !isPaneNotReady(error)) throw error;
          await wait(PANE_READY_DELAY_MS);
        }
      }
      await run(['agent', 'prompt', paneId, task]);
    } catch (e) {
      await failAfterCleanup(e, workspaceId, () => removeWorkspace(workspaceId));
    }
    return { paneId, workspaceId, branch: created.worktree.branch, path: created.worktree.path };
  }

  /** @param {string} paneId */
  async function removeWorktree(paneId) {
    if (!worktreesDir) throw new Error('herdr worktreesDir is not configured');
    const agent = (await visibleAgents()).find((row) => row.pane_id === paneId);
    if (!agent) throw new Error(`No herdr agent ${paneId} in the configured workspaces`);
    const botSpawned = String(agent.name ?? '').startsWith(BOT_PREFIX) && isInsideRoot(worktreesDir, agent.cwd);
    if (!botSpawned) throw new Error(`${paneId} is not a bot-spawned worktree`);
    return removeWorkspace(paneId.split(':')[0]);
  }

  return { listAgents, readAgent, promptAgent, spawnAgent, removeWorktree };
}
