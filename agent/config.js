import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';

const RepoNames = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

const CommandNames = z.string().regex(/^[a-z0-9][a-z0-9_-]*$/);

const ConfigSchema = z
  .object({
    workspacesDir: z.string().default('workspaces'),
    profileDir: z.string().default('profile'),
    sessionsFile: z.string().default('sessions.json'),
    plugins: z.array(z.string()).default([]),
    commands: z.record(CommandNames, z.string()).default({}),
    repos: z.record(RepoNames, z.string()).default({}),
    readOnly: z.record(RepoNames, z.string()).default({}),
    followSymlinks: z.boolean().default(false),
    owners: z.array(z.string()).default([]),
    shell: z
      .object({
        allow: z.array(z.string()).default([]),
        requireApproval: z.array(z.string()).default([]),
        approvalTimeoutMinutes: z.number().positive().default(30),
      })
      .strict()
      .default({ allow: [], requireApproval: [], approvalTimeoutMinutes: 30 }),
    codingAgents: z
      .object({
        enabled: z.boolean().default(false),
        allowPrompt: z.boolean().default(false),
        backend: z.enum(['rex', 'herdr']).default('rex'),
        bin: z.string().optional(),
        worktreesDir: z.string().optional(),
        spawn: z
          .object({
            kind: z.string().default('claude'),
            args: z.array(z.string()).default([]),
          })
          .strict()
          .default({ kind: 'claude', args: [] }),
      })
      .strict()
      .default({
        enabled: false,
        allowPrompt: false,
        backend: 'rex',
        spawn: { kind: 'claude', args: [] },
      }),
    provider: z
      .object({
        type: z.enum(['auto', 'anthropic', 'claude-code', 'anyrouter']).default('auto'),
        baseUrl: z.url().optional(),
      })
      .strict()
      .default({ type: 'auto' }),
    behavior: z
      .object({
        model: z.string().optional(),
        maxTurns: z.number().int().positive().optional(),
        allowWrite: z.boolean().default(true),
        defaultSkill: z.string().optional(),
      })
      .strict()
      .default({ allowWrite: true }),
    alerts: z
      .object({
        bots: z.array(z.string()).default([]),
        channels: z.array(z.string()).default([]),
        ownerPowers: z.boolean().default(false),
      })
      .strict()
      .default({ bots: [], channels: [], ownerPowers: false }),
    files: z
      .object({ retentionDays: z.number().positive().default(7) })
      .strict()
      .default({ retentionDays: 7 }),
    history: z
      .object({ enabled: z.boolean().default(true), dir: z.string().default('history') })
      .strict()
      .default({ enabled: true, dir: 'history' }),
    memory: z
      .object({
        enabled: z.boolean().default(true),
        dir: z.string().default('memory'),
        maxBytes: z.number().int().positive().default(8000),
      })
      .strict()
      .default({ enabled: true, dir: 'memory', maxBytes: 8000 }),
    team: z
      .object({ mcpServers: z.array(z.string().min(1)).default([]) })
      .strict()
      .default({ mcpServers: [] }),
  })
  .strict();

/**
 * @typedef {Object} AgentConfig
 * @property {string} workspacesDir - Absolute folder for cloned repos.
 * @property {string} profileDir - Absolute folder whose markdown files override the default profile.
 * @property {string} sessionsFile - Absolute JSON file that keeps each thread's session id across restarts.
 * @property {string[]} plugins - Absolute folders of extra Claude Code plugins whose skills and agents the agent can use.
 * @property {Record<string, string>} commands - Command name, typed as `/name` or `!name`, to the skill it runs.
 * @property {Record<string, string>} repos - Local repo name to absolute path.
 * @property {Record<string, string>} readOnly - Read-only folder name to absolute path. The file tools can read them but never change them.
 * @property {boolean} followSymlinks - Allow reading through symlinks that lead outside the allowed folders. Writes still need the real location inside a writable folder.
 * @property {string[]} owners - Slack user ids allowed to use the shell, prompt coding agents and approve.
 * @property {{ allow: string[], requireApproval: string[], approvalTimeoutMinutes: number }} shell
 * @property {{ enabled: boolean, allowPrompt: boolean, backend: 'rex' | 'herdr', bin: string, worktreesDir: string, spawn: { kind: string, args: string[] } }} codingAgents - backend is the terminal multiplexer that runs the agents, bin its CLI, and worktreesDir the absolute folder for its worktrees. spawn is the agent kind and extra arguments for agents the bot starts itself.
 * @property {{ type: 'auto' | 'anthropic' | 'claude-code' | 'anyrouter', baseUrl?: string }} provider - Who serves the model. auto picks the provider whose key is set, else the local Claude Code login.
 * @property {{ model?: string, maxTurns?: number, allowWrite: boolean, defaultSkill?: string }} behavior
 * @property {{ retentionDays: number }} files - Days to keep files downloaded from Slack before they are deleted.
 * @property {{ enabled: boolean, dir: string }} history - Whether to append every agent run to a JSONL file per day, and the absolute folder for those files.
 * @property {{ enabled: boolean, dir: string, maxBytes: number }} memory - Whether the agent keeps long-term memory across threads, the absolute folder for it, and the largest size of one memory file.
 * @property {{ mcpServers: string[] }} team - Profile and plugin MCP servers, by exact name, that non-owners may use.
 * @property {{ bots: string[], channels: string[], ownerPowers: boolean }} alerts - Slack bot ids whose messages trigger an alert run, channels where they do without a mention, and whether alert runs act as an owner.
 */

/**
 * @param {string} value
 * @param {string} baseDir
 * @returns {string}
 */
export function expandPath(value, baseDir) {
  const expanded = value === '~' || value.startsWith('~/') ? path.join(homedir(), value.slice(1)) : value;
  return path.resolve(baseDir, expanded);
}

/**
 * @param {z.infer<typeof ConfigSchema>['codingAgents']} codingAgents
 * @param {string} baseDir
 * @returns {AgentConfig['codingAgents']}
 */
function parseCodingAgents(codingAgents, baseDir) {
  const { backend, bin = backend, worktreesDir = `~/.${backend}/worktrees` } = codingAgents;
  return { ...codingAgents, bin, worktreesDir: expandPath(worktreesDir, baseDir) };
}

/**
 * @param {unknown} raw
 * @param {string} baseDir - Folder that relative paths in the config resolve against.
 * @returns {AgentConfig}
 */
export function parseConfig(raw, baseDir) {
  const parsed = ConfigSchema.parse(raw ?? {});
  return {
    workspacesDir: expandPath(parsed.workspacesDir, baseDir),
    profileDir: expandPath(parsed.profileDir, baseDir),
    sessionsFile: expandPath(parsed.sessionsFile, baseDir),
    plugins: parsed.plugins.map((dir) => expandPath(dir, baseDir)),
    commands: parsed.commands,
    repos: Object.fromEntries(Object.entries(parsed.repos).map(([name, dir]) => [name, expandPath(dir, baseDir)])),
    readOnly: Object.fromEntries(
      Object.entries(parsed.readOnly).map(([name, dir]) => [name, expandPath(dir, baseDir)]),
    ),
    followSymlinks: parsed.followSymlinks,
    owners: parsed.owners,
    shell: parsed.shell,
    codingAgents: parseCodingAgents(parsed.codingAgents, baseDir),
    provider: parsed.provider,
    behavior: parsed.behavior,
    alerts: parsed.alerts,
    files: parsed.files,
    history: { enabled: parsed.history.enabled, dir: expandPath(parsed.history.dir, baseDir) },
    memory: { ...parsed.memory, dir: expandPath(parsed.memory.dir, baseDir) },
    team: parsed.team,
  };
}

/**
 * @returns {string} The per-user config file, kept outside the code repo.
 */
export function defaultConfigFile() {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(configHome, 'slack-agent', 'config.json');
}

/**
 * @returns {string} The config file named by AGENT_CONFIG, or the per-user default.
 */
export function configFilePath() {
  return path.resolve(process.env.AGENT_CONFIG || defaultConfigFile());
}

/**
 * Load the config named by AGENT_CONFIG, or the per-user default. A missing default file means defaults.
 * @returns {AgentConfig}
 */
export function loadConfig() {
  const file = configFilePath();
  if (!existsSync(file)) {
    if (process.env.AGENT_CONFIG) throw new Error(`AGENT_CONFIG file not found: ${file}`);
    return parseConfig({}, process.cwd());
  }
  return parseConfig(JSON.parse(readFileSync(file, 'utf8')), path.dirname(file));
}
