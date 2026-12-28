import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { readableThread, readThread } from '../thread-context/thread-history.js';
import { requestApproval } from './approvals.js';
import { buildFollowupActions, parseBlockMessage } from './blocks.js';
import { parseChartSpec, renderChart } from './charts.js';
import { commandPrompt, defaultSkillPrompt } from './commands.js';
import { loadConfig } from './config.js';
import { conversationPrompt, NO_REPLY } from './conversation.js';
import { followupStore } from './followups.js';
import { createHerdrClient, createHerdrRunner } from './herdr.js';
import { createRunLog, recordRun, trackMessage } from './history.js';
import { allowedMcpServers, pluginMcpServers } from './mcp-servers.js';
import { createMemoryStore, MAX_MEMORY_LENGTH, memoryPrompt } from './memory.js';
import { createProfile, DEFAULT_PROFILE_DIR, pluginSkills } from './profile.js';
import { resolveProvider } from './provider.js';
import { createRexClient, createRexRunner } from './rex.js';
import { createShellGuard, matchesAny } from './shell.js';
import { checkUploadPath, uploadToThread } from './uploads.js';
import { addWorkspace, createPathGuard, getWorkspacesRoot, listWorkspaces, resolveLocalRepos } from './workspaces.js';

const READ_TOOLS = ['Read', 'Glob', 'Grep'];
const WRITE_TOOLS = ['Edit', 'Write'];
const PROFILE_TOOLS = ['Agent', 'Skill'];

const SLACK_MCP_URL = 'https://mcp.slack.com/mcp';

/**
 * @typedef {Object} AgentDeps
 * @property {import('@slack/web-api').WebClient} client
 * @property {string} userId
 * @property {string} channelId
 * @property {string} threadTs
 * @property {string} messageTs
 * @property {string} [messageText] - The message as Slack sent it, to find who it tags.
 * @property {import('./history.js').AgentSource} source - What started the run, kept in the conversation history.
 * @property {string[]} [fileNames] - Names of the files attached to the message, kept in the conversation history.
 * @property {string} [userToken]
 * @property {string} [botUserId] - This app's Slack user id, so the agent can tell its own mention from other people's.
 * @property {boolean} [trusted] - True for runs started by the app itself that act as an owner: schedules, and alerts when `alerts.ownerPowers` is on.
 * @property {(label: string) => void} [onProgress] - Called with a short status label each time the agent calls a tool.
 * @property {import('./followups.js').FollowupStore} [followups] - Where follow-up button prompts are kept. Defaults to the shared store.
 */

/**
 * @typedef {Object} AgentPowers
 * @property {boolean} owner
 * @property {boolean} shell
 * @property {boolean} agentPrompt
 * @property {boolean} requestApproval
 * @property {boolean} postMessage
 * @property {string[] | 'all'} mcpServers
 */

/**
 * What a run may do, from the config and who started it.
 * @param {import('./config.js').AgentConfig} config
 * @param {AgentDeps} [deps]
 * @returns {AgentPowers}
 */
export function agentPowers(config, deps) {
  const owner = Boolean(deps && (deps.trusted || config.owners.includes(deps.userId)));
  const shell = owner && config.shell.allow.length > 0;
  const agentPrompt = owner && config.codingAgents.enabled && config.codingAgents.allowPrompt;
  return {
    owner,
    shell,
    agentPrompt,
    requestApproval: (shell || agentPrompt) && config.owners.length > 0,
    postMessage: owner && Boolean(deps?.client),
    mcpServers: owner ? 'all' : config.team.mcpServers,
  };
}

/**
 * Run the agent with the given text and optional session ID, and append the run to the conversation history.
 * @param {string} text - The user's message text.
 * @param {string} [sessionId] - An existing session ID to resume conversation.
 * @param {AgentDeps} [deps] - Dependencies for tools that need Slack API access.
 * @param {typeof query} [queryFn] - The SDK query function, replaceable in tests.
 * @returns {Promise<{responseText: string, sessionId: string | null}>}
 */
export async function runAgent(text, sessionId = undefined, deps = undefined, queryFn = query) {
  const config = loadConfig();
  const log = createRunLog();
  const startedAt = new Date();
  /** @type {unknown} */
  let failure;
  try {
    await executeAgent(config, text, sessionId, deps, queryFn, log);
  } catch (e) {
    failure = e;
  }
  recordRun(config.history, {
    resumedSessionId: sessionId,
    startedAt,
    durationMs: Date.now() - startedAt.getTime(),
    text,
    deps,
    log,
    failure,
  });
  if (failure) throw failure;
  return { responseText: log.responseParts.join('\n'), sessionId: log.result?.session_id ?? null };
}

/**
 * @param {import('./config.js').AgentConfig} config
 * @param {string} text
 * @param {string | undefined} sessionId
 * @param {AgentDeps | undefined} deps
 * @param {typeof query} queryFn
 * @param {import('./history.js').RunLog} log - Filled in with what the run did, also when it throws.
 * @returns {Promise<void>}
 */
async function executeAgent(config, text, sessionId, deps, queryFn, log) {
  const profile = createProfile([DEFAULT_PROFILE_DIR, config.profileDir]);
  const powers = agentPowers(config, deps);
  const pluginDirs = config.plugins.filter((dir) => {
    if (existsSync(dir)) return true;
    console.warn(`Skipping missing plugin folder: ${dir}`);
    return false;
  });
  const skillDirs = [...profile.dirs, ...pluginDirs];
  const prompt = commandPrompt(text, config.commands, profile, skillDirs);

  const addEmojiReactionTool = tool(
    'add_emoji_reaction',
    profile.text('tools/add_emoji_reaction.md'),
    { emoji_name: z.string().describe("The Slack emoji name without colons (e.g. 'tada', 'wrench', 'pray').") },
    async ({ emoji_name }) => {
      if (!deps) {
        return { content: [{ type: 'text', text: 'No deps available to add reaction.' }] };
      }

      // Skip ~15% of reactions to feel more natural
      if (Math.random() < 0.15) {
        return {
          content: [
            { type: 'text', text: `Skipped :${emoji_name}: reaction (randomly omitted to avoid over-reacting)` },
          ],
        };
      }

      try {
        await deps.client.reactions.add({
          channel: deps.channelId,
          timestamp: deps.messageTs,
          name: emoji_name,
        });
        return { content: [{ type: 'text', text: `Reacted with :${emoji_name}:` }] };
      } catch (e) {
        const err = /** @type {any} */ (e);
        return { content: [{ type: 'text', text: `Could not add reaction: ${err.data?.error || err.message}` }] };
      }
    },
  );

  const readThreadTool = tool(
    'read_thread',
    profile.text('tools/read_thread.md'),
    {
      channel: z.string().optional().describe('Channel id. Defaults to the current channel.'),
      thread_ts: z.string().optional().describe('Timestamp of the thread parent. Defaults to the current thread.'),
    },
    async ({ channel, thread_ts }) => {
      if (!deps) {
        return { content: [{ type: 'text', text: profile.text('slack/no-thread.md') }] };
      }
      const target = readableThread({ channel, thread_ts }, deps, powers.owner);
      if (!target) {
        return { content: [{ type: 'text', text: profile.text('slack/read-thread-denied.md') }] };
      }
      try {
        const text = await readThread(deps.client, target.channel, target.threadTs, deps.botUserId);
        return { content: [{ type: 'text', text }] };
      } catch (e) {
        const err = /** @type {any} */ (e);
        return { content: [{ type: 'text', text: `Could not read thread: ${err.data?.error || err.message}` }] };
      }
    },
  );

  const workspacesRoot = getWorkspacesRoot(config.workspacesDir);
  const localRepos = resolveLocalRepos(config.repos);
  const readOnlyRepos = resolveLocalRepos(config.readOnly);
  const roots = [
    { dir: workspacesRoot, writable: true },
    ...Object.values(localRepos).map((dir) => ({ dir, writable: true })),
    ...Object.values(readOnlyRepos).map((dir) => ({ dir, writable: false })),
    ...profile.dirs.map((dir) => ({ dir: path.join(dir, 'skills'), writable: false })),
    ...pluginDirs.map((dir) => ({ dir, writable: false })),
  ];
  const accessOptions = { followSymlinks: config.followSymlinks };
  const fileTools = config.behavior.allowWrite ? [...READ_TOOLS, ...WRITE_TOOLS] : READ_TOOLS;

  const listWorkspacesTool = tool('list_workspaces', profile.text('tools/list_workspaces.md'), {}, async () => {
    const names = listWorkspaces(workspacesRoot, localRepos, readOnlyRepos);
    return { content: [{ type: 'text', text: names.length ? names.join('\n') : 'No workspaces yet.' }] };
  });

  const addWorkspaceTool = tool(
    'add_workspace',
    profile.text('tools/add_workspace.md'),
    {
      url: z.string().describe('The https git URL of the repo to clone.'),
      name: z.string().optional().describe('Folder name for the workspace. Defaults to the repo name.'),
    },
    async ({ url, name }) => {
      try {
        const added = await addWorkspace(workspacesRoot, url, name);
        return { content: [{ type: 'text', text: `Added workspace ${added}` }] };
      } catch (e) {
        const err = /** @type {any} */ (e);
        return { content: [{ type: 'text', text: `Could not add workspace: ${err.stderr || err.message}` }] };
      }
    },
  );

  /** @type {import('@anthropic-ai/claude-agent-sdk').SdkMcpToolDefinition<any>[]} */
  const tools = [addEmojiReactionTool, readThreadTool, listWorkspacesTool, addWorkspaceTool];
  let systemPrompt = profile.text('prompts/system.md');
  if (deps?.botUserId) {
    systemPrompt += `\n\n${profile.render('prompts/identity.md', { botUserId: deps.botUserId })}`;
  }
  /** @type {string[]} */
  const perRunPrompts = [];
  if (deps?.client && deps.channelId && deps.threadTs) {
    perRunPrompts.push(await conversationPrompt(profile, deps));
  }
  if (config.memory.enabled) {
    const memory = createMemoryStore({ dir: config.memory.dir, maxBytes: config.memory.maxBytes });
    const userId = deps?.userId ?? '';
    const limit = String(config.memory.maxBytes);
    /** @param {string} text */
    const reply = (text) => ({ content: [{ type: /** @type {const} */ ('text'), text }] });
    const scope = z
      .enum(['me', 'team'])
      .describe('"me" for the person asking, "team" for everyone. Team is for owners only.');

    tools.push(
      tool(
        'remember',
        profile.text('tools/remember.md'),
        { scope, text: z.string().describe('The memory, one short self-contained sentence.') },
        async (input) => {
          if (input.scope === 'team' && !powers.owner) return reply(profile.text('memory/team-denied.md'));
          const { status } = await memory.remember({ ...input, userId, authorId: userId });
          return reply(
            profile.render(`memory/remember-${status}.md`, {
              limit: status === 'too-long' ? String(MAX_MEMORY_LENGTH) : limit,
            }),
          );
        },
      ),
      tool(
        'forget',
        profile.text('tools/forget.md'),
        { scope, match: z.string().describe('Words that appear in the memories to remove.') },
        async (input) => {
          if (input.scope === 'team' && !powers.owner) return reply(profile.text('memory/team-denied.md'));
          const { status, removed } = await memory.forget({ ...input, userId });
          return reply(
            profile.render(`memory/forget-${status}.md`, {
              count: String(removed.length),
              removed: removed.map((line) => `- ${line}`).join('\n'),
            }),
          );
        },
      ),
    );
    perRunPrompts.push(await memoryPrompt(profile, memory, userId));
  }

  /** @type {Set<string>} */
  const approvedCommands = new Set();

  if (config.codingAgents.enabled) {
    const { backend, bin, worktreesDir, spawn } = config.codingAgents;
    const agentRoots = [...roots.map(({ dir }) => dir), worktreesDir];
    const codingAgents =
      backend === 'rex'
        ? createRexClient(createRexRunner(bin), agentRoots, worktreesDir, { kind: spawn.kind })
        : createHerdrClient(createHerdrRunner(bin), agentRoots, worktreesDir);
    /** @param {string} text */
    const textResult = (text) => ({ content: [{ type: /** @type {const} */ ('text'), text }] });
    /** @param {() => Promise<string>} action */
    const agentResult = async (action) => {
      try {
        return textResult(await action());
      } catch (e) {
        const err = /** @type {any} */ (e);
        return textResult(`${backend} failed: ${err.stderr || err.message}`);
      }
    };

    tools.push(
      tool('coding_agent_list', profile.render('tools/coding_agent_list.md', { backend }), {}, () =>
        agentResult(async () => {
          const agents = await codingAgents.listAgents();
          if (!agents.length) return `No ${backend} agents in your workspaces.`;
          return agents.map((a) => `${a.paneId} [${a.agent}, ${a.status}] ${a.cwd}: ${a.title}`).join('\n');
        }),
      ),
      tool(
        'coding_agent_read',
        profile.render('tools/coding_agent_read.md', { backend }),
        {
          pane_id: z.string().describe('The pane id from coding_agent_list.'),
          lines: z.number().optional().describe('How many recent lines to read. Defaults to 80.'),
        },
        ({ pane_id, lines }) => agentResult(() => codingAgents.readAgent(pane_id, lines)),
      ),
    );
    systemPrompt += `\n\n${profile.render('prompts/coding-agents.md', { backend })}`;

    if (powers.agentPrompt) {
      /** @param {string} text */
      const needsApproval = (text) =>
        matchesAny(config.shell.requireApproval, text) && !approvedCommands.has(text.trim());
      const approvalMessage =
        'This prompt needs approval. Call request_approval with this exact prompt as the command, then send it again.';
      tools.push(
        tool(
          'coding_agent_prompt',
          profile.render('tools/coding_agent_prompt.md', { backend }),
          {
            pane_id: z.string().describe('The pane id from coding_agent_list.'),
            text: z.string().describe('The prompt to submit.'),
          },
          ({ pane_id, text }) =>
            agentResult(async () => {
              if (needsApproval(text)) return approvalMessage;
              return codingAgents.promptAgent(pane_id, text);
            }),
        ),
        tool(
          'coding_agent_spawn',
          profile.render('tools/coding_agent_spawn.md', { backend }),
          {
            repo: z.string().describe('Absolute path of a repo inside a workspace, from list_workspaces.'),
            task: z.string().describe('The task prompt for the new agent.'),
            slug: z.string().describe('A short name for the task, such as fix-login-redirect.'),
          },
          ({ repo, task, slug }) =>
            agentResult(async () => {
              if (needsApproval(task)) return approvalMessage;
              const spawned = await codingAgents.spawnAgent({
                repo,
                task,
                slug,
                kind: spawn.kind,
                args: spawn.args,
              });
              return JSON.stringify(spawned);
            }),
        ),
        tool(
          'coding_agent_remove_worktree',
          profile.render('tools/coding_agent_remove_worktree.md', { backend }),
          { pane_id: z.string().describe('The pane id of a bot-spawned agent from coding_agent_list.') },
          ({ pane_id }) => agentResult(() => codingAgents.removeWorktree(pane_id)),
        ),
      );
      systemPrompt += `\n${profile.render('prompts/coding-agents-prompt.md', { backend })}`;
    }
  }

  const shellTools = powers.shell ? ['Bash'] : [];

  if (powers.shell) {
    systemPrompt += `\n\n${profile.text('prompts/shell.md')}`;
  }

  if (powers.requestApproval && deps) {
    tools.push(
      tool(
        'request_approval',
        profile.text('tools/request_approval.md'),
        {
          command: z.string().describe('The exact shell command or coding agent prompt to approve.'),
          summary: z.string().describe('One line on what the command does and why.'),
        },
        async ({ command, summary }) => {
          const { outcome } = await requestApproval({
            client: deps.client,
            channelId: deps.channelId,
            threadTs: deps.threadTs,
            summary,
            prompt: profile.render('slack/approval.md', {
              owners: config.owners.map((owner) => `<@${owner}>`).join(' '),
              summary,
              command,
            }),
            owners: config.owners,
            timeoutMs: config.shell.approvalTimeoutMinutes * 60_000,
          });
          if (outcome === 'approved') approvedCommands.add(command.trim());
          return { content: [{ type: 'text', text: `Approval ${outcome} for: ${command}` }] };
        },
      ),
    );
  }

  if (powers.postMessage && deps) {
    tools.push(
      tool(
        'post_message',
        profile.text('tools/post_message.md'),
        {
          channel: z.string().describe('The Slack channel id (C…), DM id (D…) or user id (U…) to post to.'),
          text: z.string().describe('The message in markdown.'),
          thread_ts: z.string().optional().describe('The ts of the parent message to reply in its thread.'),
        },
        async ({ channel, text, thread_ts }) => {
          try {
            const posted = await deps.client.chat.postMessage({
              channel,
              markdown_text: text,
              ...(thread_ts && { thread_ts }),
            });
            const link = await deps.client.chat.getPermalink({
              channel: /** @type {string} */ (posted.channel),
              message_ts: /** @type {string} */ (posted.ts),
            });
            return { content: [{ type: 'text', text: `Posted: ${link.permalink}` }] };
          } catch (e) {
            const err = /** @type {any} */ (e);
            return { content: [{ type: 'text', text: `Could not post message: ${err.data?.error || err.message}` }] };
          }
        },
      ),
    );
  }

  if (deps?.client) {
    tools.push(
      tool(
        'post_blocks',
        profile.text('tools/post_blocks.md'),
        {
          text: z.string().describe('Plain fallback text for notifications.'),
          blocks: z.array(z.record(z.string(), z.unknown())).describe('Slack Block Kit blocks.'),
          buttons: z
            .array(z.record(z.string(), z.unknown()))
            .optional()
            .describe("Up to 5 follow-up buttons: { label, prompt, style?: 'primary' | 'danger' }."),
        },
        async (input) => {
          const parsed = parseBlockMessage(input);
          if (!parsed.ok) return { content: [{ type: 'text', text: parsed.error }] };
          const { text, blocks, buttons = [] } = parsed.message;
          const followups = deps.followups ?? followupStore;
          const withIds = buttons.map((button) => ({
            ...button,
            id: followups.add({
              label: button.label,
              prompt: button.prompt,
              channelId: deps.channelId,
              threadTs: deps.threadTs,
            }),
          }));
          try {
            const posted = await deps.client.chat.postMessage({
              channel: deps.channelId,
              thread_ts: deps.threadTs,
              text,
              blocks: withIds.length ? [...blocks, buildFollowupActions(withIds)] : blocks,
            });
            return { content: [{ type: 'text', text: `ok, posted ts ${posted.ts}` }] };
          } catch (e) {
            const err = /** @type {any} */ (e);
            return { content: [{ type: 'text', text: `Could not post blocks: ${err.data?.error || err.message}` }] };
          }
        },
      ),
    );
    tools.push(
      tool(
        'render_chart',
        profile.text('tools/render_chart.md'),
        {
          spec: z.record(z.string(), z.unknown()).describe('A Vega-Lite spec with the data inline in data.values.'),
          title: z.string().optional().describe('File title shown in Slack.'),
          alt_text: z.string().optional().describe('What the chart shows, for screen readers.'),
        },
        async ({ spec, title, alt_text }) => {
          const parsed = parseChartSpec(spec);
          if (!parsed.ok) return { content: [{ type: 'text', text: parsed.error }] };
          let png;
          try {
            png = await renderChart(parsed.spec);
          } catch (e) {
            const err = /** @type {any} */ (e);
            return { content: [{ type: 'text', text: `Chart rejected, fix the spec and retry: ${err.message}` }] };
          }
          try {
            const permalink = await uploadToThread({
              client: deps.client,
              channelId: deps.channelId,
              threadTs: deps.threadTs,
              file: png,
              filename: 'chart.png',
              title,
              altText: alt_text,
            });
            return { content: [{ type: 'text', text: `Chart posted: ${permalink}` }] };
          } catch (e) {
            const err = /** @type {any} */ (e);
            return { content: [{ type: 'text', text: `Could not upload chart: ${err.data?.error || err.message}` }] };
          }
        },
      ),
      tool(
        'upload_file',
        profile.text('tools/upload_file.md'),
        {
          path: z.string().describe('Path of the file inside a workspace.'),
          title: z.string().optional().describe('File title shown in Slack.'),
          comment: z.string().optional().describe('A short message posted with the file.'),
        },
        async ({ path: target, title, comment }) => {
          const checked = checkUploadPath(roots, target, accessOptions);
          if (!checked.ok) return { content: [{ type: 'text', text: checked.error }] };
          try {
            const permalink = await uploadToThread({
              client: deps.client,
              channelId: deps.channelId,
              threadTs: deps.threadTs,
              file: readFileSync(checked.path),
              filename: path.basename(checked.path),
              title,
              comment,
            });
            return { content: [{ type: 'text', text: `File posted: ${permalink}` }] };
          } catch (e) {
            const err = /** @type {any} */ (e);
            return { content: [{ type: 'text', text: `Could not upload file: ${err.data?.error || err.message}` }] };
          }
        },
      ),
    );
    systemPrompt += `\n\n${profile.text('prompts/slack-format.md')}`;
  }

  if (config.behavior.defaultSkill) {
    systemPrompt += `\n\n${defaultSkillPrompt(config.behavior.defaultSkill, profile, skillDirs)}`;
  }

  if (profile.has('prompts/instructions.md')) {
    systemPrompt += `\n\n${profile.text('prompts/instructions.md')}`;
  }

  if (deps?.source === 'mention' || deps?.source === 'thread') {
    systemPrompt += `\n\n${profile.render('prompts/reply-judgment.md', { noReply: NO_REPLY })}`;
  }

  for (const prompt of perRunPrompts) {
    systemPrompt += `\n\n${prompt}`;
  }

  const agentToolsServer = createSdkMcpServer({
    name: 'agent-tools',
    version: '1.0.0',
    tools,
  });

  /** @type {Record<string, any>} */
  const mcpServers = { 'agent-tools': agentToolsServer };
  const allowedTools = [...tools.map((t) => t.name), ...fileTools, ...shellTools, ...PROFILE_TOOLS];

  if (deps?.userToken) {
    mcpServers['slack-mcp'] = {
      type: 'http',
      url: SLACK_MCP_URL,
      headers: { Authorization: `Bearer ${deps.userToken}` },
    };
    allowedTools.push('mcp__slack-mcp__*');
  }

  if (powers.mcpServers !== 'all') {
    const teamServers = allowedMcpServers(pluginMcpServers(skillDirs), powers.mcpServers);
    for (const [name, server] of Object.entries(teamServers)) {
      if (Object.hasOwn(mcpServers, name)) continue;
      mcpServers[name] = server;
      allowedTools.push(`mcp__${name}__*`);
    }
  }

  const provider = resolveProvider(config.provider, config.behavior.model);

  /** @type {import('@anthropic-ai/claude-agent-sdk').Options} */
  const options = {
    systemPrompt,
    mcpServers,
    allowedTools,
    tools: [...fileTools, ...shellTools, ...PROFILE_TOOLS],
    settingSources: [],
    managedSettings: { disableClaudeAiConnectors: true },
    env: { ...provider.env, MCP_CONNECTION_NONBLOCKING: 'false' },
    plugins: skillDirs.map((dir) => ({
      type: /** @type {const} */ ('local'),
      path: dir,
      skipMcpDiscovery: !powers.owner,
    })),
    skills: [...profile.skills(), ...pluginSkills(pluginDirs)],
    cwd: workspacesRoot,
    additionalDirectories: roots.slice(1).map(({ dir }) => dir),
    hooks: {
      PreToolUse: [
        { matcher: fileTools.join('|'), hooks: [createPathGuard(roots, accessOptions)] },
        { matcher: 'Bash', hooks: [createShellGuard(config.shell, approvedCommands)] },
      ],
    },
    ...(provider.model && { model: provider.model }),
    ...(config.behavior.maxTurns && { maxTurns: config.behavior.maxTurns }),
    permissionMode: 'bypassPermissions',
    ...(sessionId && { resume: sessionId }),
  };

  for await (const message of queryFn({ prompt, options })) {
    trackMessage(log, message);
    if (message.type === 'assistant') {
      for (const block of message.message.content) {
        if (block.type === 'tool_use') {
          deps?.onProgress?.(profile.progress(block.name));
        }
      }
    }
  }
}
