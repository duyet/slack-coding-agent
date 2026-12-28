# Slack Coding Agent

An AI agent for Slack that works on your repos. It answers questions, edits code, runs an allow-listed shell with approval buttons, hands long tasks to coding agents and runs scheduled jobs. Built with [Bolt for JavaScript](https://docs.slack.dev/tools/bolt-js/) and the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview).

It started from Slack's [bolt-js-starter-agent](https://github.com/slack-samples/bolt-js-starter-agent) (MIT).

## Quick start

You need Node.js 24 and a Slack workspace where you can install apps. In a clone of this repo:

```sh
npm install
npm run setup
```

`npm run setup` asks about your bot, owners, repos, model provider and how it will run, then writes to `~/.config/slack-agent`:

| File | What it is |
|---|---|
| `config.json` | [Agent config](#agent-config) |
| `manifest.json` | The Slack app under your bot's name |
| `profile/prompts/instructions.md` | What your team does and the rules to follow |
| `profile/schedules/*.md` | A scheduled job, if you add one |
| `deploy/` | A launchd or systemd service, if you choose one |

It ends with the steps left to do: create the Slack app, put the tokens in `.env`, check and start. Your settings stay outside this repo.

- `npm run setup -- --check` tells you what is missing before the first start.
- `npm run setup -- --dir ~/.config/my-other-bot` sets up a second bot.
- `npm run setup -- --force` replaces an existing config and keeps a copy of the old files.

To fit it to your own workflow, see [Customization](./docs/customization.md). To run it all the time, see [Deployment](./docs/deployment.md).

## App Overview

People reach the agent in four ways:

* **App Home** — Displays a welcome message with instructions on how to interact.
* **Direct Messages** — Users message the agent directly. It responds in-thread, maintaining context across follow-ups.
* **Channel @mentions** — Mention the agent in any channel to get a response without leaving the conversation.
* **Assistant Panel** — Users click _Add Agent_ in Slack, select the agent, and pick from suggested prompts or type a message.

### Slack MCP Server

When connected to the [Slack MCP Server](https://github.com/slackapi/slack-mcp-server), the agent can search messages and files, read channel history and threads, send and schedule messages, and create and update canvases. When deployed with OAuth (HTTP mode), the agent automatically connects to the Slack MCP Server using the user's token.

## Setup

Before getting started, make sure you have a development workspace where you have permissions to install apps.

### Developer Program

Join the [Slack Developer Program](https://api.slack.com/developer-program) for exclusive access to sandbox environments for building and testing your apps, tooling, and resources created to help you build and grow.

### Claude Code, Codex, Cursor, and Other Coding Agents

Install the [Slack MCP and Skills Plugin](https://docs.slack.dev/ai/slack-skills-plugin/) so your coding agent can create, run, and deploy Slack apps, look up Web API methods and scopes, and build Block Kit without guessing.

#### Claude Code

Run this in a Claude Code session:

```
/plugin install slack@claude-plugins-official
```

#### Codex

Run this in your terminal:

```sh
codex plugin marketplace add slackapi/slack-skills-plugin
codex plugin add slack@slack
```

#### Cursor

Run this in a Cursor Agent chat:

```
/add-plugin slack
```

#### Other agents

Install the skills with `npx skills`, using your [agent's identifier](https://github.com/vercel-labs/skills#supported-agents):

```sh
npx skills add slackapi/slack-skills-plugin -y -a <agent>

# For example, OpenCode
npx skills add slackapi/slack-skills-plugin -y -a opencode
```

### Create the Slack app

<details><summary><strong>Using Slack CLI</strong></summary>

Install the latest version of the Slack CLI for your operating system:

* [Slack CLI for macOS & Linux](https://docs.slack.dev/tools/slack-cli/guides/installing-the-slack-cli-for-mac-and-linux/)
* [Slack CLI for Windows](https://docs.slack.dev/tools/slack-cli/guides/installing-the-slack-cli-for-windows/)

You'll also need to log in if this is your first time using the Slack CLI.

```sh
slack login
```

Run `slack run` in your clone of this repo to create the app from `manifest.json`.

</details>

<details><summary><strong>Using App Settings</strong></summary>

#### Create Your Slack App

1. Open [https://api.slack.com/apps/new](https://api.slack.com/apps/new) and choose "From an app manifest"
2. Choose the workspace you want to install the application to
3. Copy the contents of [manifest.json](./manifest.json) into the text box that says `*Paste your manifest code here*` (within the JSON tab) and click _Next_
4. Review the configuration and click _Create_
5. Click _Install to Workspace_ and _Allow_ on the screen that follows. You'll then be redirected to the App Configuration dashboard.

#### Environment Variables

Before you can run the app, you'll need to store some environment variables.

1. Rename `.env.sample` to `.env`.
2. Open your apps setting page from [this list](https://api.slack.com/apps), click _OAuth & Permissions_ in the left hand menu, then copy the _Bot User OAuth Token_ into your `.env` file under `SLACK_BOT_TOKEN`.

```sh
SLACK_BOT_TOKEN=YOUR_SLACK_BOT_TOKEN
```

3. Click _Basic Information_ from the left hand menu and follow the steps in the _App-Level Tokens_ section to create an app-level token with the `connections:write` scope. Copy that token into your `.env` as `SLACK_APP_TOKEN`.

```sh
SLACK_APP_TOKEN=YOUR_SLACK_APP_TOKEN
```

</details>

#### Install dependencies

```sh
npm install
```

## Providers

The agent works with three model providers. With no setting it uses the first one it finds, in this order:

| `provider.type` | Used when | Credential in `.env` |
|---|---|---|
| `anthropic` | A Claude API key is set | `ANTHROPIC_API_KEY` from the [Claude Console](https://platform.claude.com) |
| `anyrouter` | An [AnyRouter](https://anyrouter.dev) key is set | `ANYROUTER_API_KEY` from the [dashboard](https://anyrouter.dev/dashboard/keys) |
| `claude-code` | Neither key is set | None. It uses the Claude Code login on this machine, or `CLAUDE_CODE_OAUTH_TOKEN` |

Set the type in the agent config to choose one yourself:

```json
"provider": { "type": "anyrouter" },
"behavior": { "model": "sonnet" }
```

- **Models.** `sonnet`, `opus` and `haiku` follow new versions. AnyRouter maps them to its `-latest` models. The other two use the newest version that the installed Claude Agent SDK knows, so update the SDK to move on. AnyRouter also takes any of its own ids, such as `anyrouter/free`.
- **Another gateway.** `provider.baseUrl` replaces the API address for `anthropic` and `anyrouter`.
- **Isolation.** With `anyrouter`, your Anthropic credentials are removed from the agent's environment, so they are never sent there.
- **Cost.** `npm run analytics` shows the SDK's estimate. Check your provider's dashboard for the real cost.
- **Claude Code login.** It is meant for your own bot on your own machine. Anthropic [does not allow](https://code.claude.com/docs/en/agent-sdk/overview) offering claude.ai login or its rate limits in a product for other people. Use an API key for a bot that a team shares.

The app stops at startup with a clear message when the chosen provider has no key.

## Development

### Starting the app

<details><summary><strong>Using the Slack CLI</strong></summary>

#### Slack CLI

```sh
slack run
```

</details>

<details><summary><strong>Using the Terminal</strong></summary>

#### Terminal

```sh
npm start
```

</details>

<details><summary><strong>Using OAuth HTTP Server (with ngrok)</strong></summary>

#### OAuth HTTP Server

This mode uses an HTTP server instead of Socket Mode, which is required for OAuth-based distribution.

1. Install [ngrok](https://ngrok.com/download) and start a tunnel:

```sh
ngrok http 3000
```

2. Copy the `https://*.ngrok-free.app` URL from the ngrok output.

<details><summary><strong>Using Slack CLI</strong></summary>

#### Slack CLI

3. Update `manifest.json` for HTTP mode:
   - Set `socket_mode_enabled` to `false`
   - Replace `ngrok-free.app` with your ngrok domain (e.g. `YOUR_NGROK_SUBDOMAIN.ngrok-free.app`)

4. Create a new local dev app:

```sh
slack install -E local
```

5. _(Slack CLI < v4.1.0 only)_ Enable MCP for your app:
   - Run `slack app settings` to open your app's settings
   - Navigate to **Agents & AI Apps** in the left-side navigation
   - Toggle **Model Context Protocol** on

6. Update your `.env` OAuth environment variables:
   - Run `slack app settings` to open App Settings
   - Copy **Client ID**, **Client Secret**, and **Signing Secret**
   - Update `SLACK_REDIRECT_URI` in `.env` with your ngrok domain

```sh
SLACK_CLIENT_ID=YOUR_CLIENT_ID
SLACK_CLIENT_SECRET=YOUR_CLIENT_SECRET
SLACK_REDIRECT_URI=https://YOUR_NGROK_SUBDOMAIN.ngrok-free.app/slack/oauth_redirect
SLACK_SIGNING_SECRET=YOUR_SIGNING_SECRET
```

7. Start the app:

```sh
slack run app-oauth.js
```

8. Click the install URL printed in the terminal to install the app to your workspace via OAuth.

</details>

<details><summary><strong>Using the Terminal</strong></summary>

#### Terminal

3. Create your Slack app at [api.slack.com/apps/new](https://api.slack.com/apps/new) using [`manifest.json`](./manifest.json). Before pasting the manifest, set `socket_mode_enabled` to `false` and replace `ngrok-free.app` with your ngrok domain.

4. Install the app to your workspace and copy the following values into your `.env`:
   - **Signing Secret** — from _Basic Information_
   - **Bot User OAuth Token** — from _OAuth & Permissions_
   - **Client ID** and **Client Secret** — from _Basic Information_

```sh
SLACK_SIGNING_SECRET=YOUR_SIGNING_SECRET
SLACK_BOT_TOKEN=xoxb-YOUR_BOT_TOKEN
SLACK_CLIENT_ID=YOUR_CLIENT_ID
SLACK_CLIENT_SECRET=YOUR_CLIENT_SECRET
SLACK_REDIRECT_URI=https://YOUR_NGROK_SUBDOMAIN.ngrok-free.app/slack/oauth_redirect
```

Replace `your-subdomain` in `SLACK_REDIRECT_URI` with your ngrok subdomain.

5. Start the app:

```sh
node app-oauth.js
```

6. Click the install URL printed in the terminal to install the app to your workspace via OAuth.

</details>

> **Note:** Each time ngrok restarts, it generates a new URL. You'll need to update the ngrok domain in `manifest.json`, `SLACK_REDIRECT_URI` in your `.env`, and re-install the app.

</details>

### Using the App

Once the agent is running, there are several ways to interact:

**App Home** — Open the agent in Slack and click the _Home_ tab. You'll see a welcome message with instructions on how to interact.

**Direct Messages** — Open a DM with the agent. You'll see suggested prompts like _Write a Message_, _Summarize_, and _Brainstorm_ — pick one or type your own message. The agent replies in a thread. Send follow-up messages in the same thread and the agent will maintain the full conversation context.

**Channel @mentions** — Invite the agent to a channel by typing `/invite @agent-name` in the message box, then @mention it followed by your message. The agent responds in a thread so the channel stays clean.

**Assistant Panel** — Click _Add Agent_ in the top-right corner of Slack, select the agent from the list, then pick a suggested prompt or type a message.

### Linting

```sh
# Run Biome for linting and formatting
npm run lint

# Auto-fix lint and format issues
npm run lint:fix
```

### Testing

```sh
# Run unit tests
npm test
```

## Project Structure

### `manifest.json`

`manifest.json` is a configuration for Slack apps. With a manifest, you can create an app with a pre-defined configuration, or adjust the configuration of an existing app.

### `app.js`

`app.js` is the entry point for the application and is the file you'll run to start the server. This project aims to keep this file as thin as possible, primarily using it as a way to route inbound requests.

### `app-oauth.js`

`app-oauth.js` is an alternative entry point that runs the app in HTTP mode instead of Socket Mode. This is intended for deployments that use OAuth for app distribution. See the OAuth HTTP Server section under Development for setup instructions.

### `/listeners`

Every incoming request is routed to a "listener". This directory groups each listener based on the Slack Platform feature used.

**`/listeners/events`** — Handles incoming events:

* `app-home-opened.js` — Publishes the App Home view, or pins suggested prompts to the agent DM Messages tab (branches on `event.tab`).
* `app-mentioned.js` — Responds to @mentions in channels.
* `message.js` — Responds to direct messages from users.

**`/listeners/actions`** — Handles interactive components:

* `feedback-buttons.js` — Handles thumbs up/down feedback on agent responses.

**`/listeners/views`** — Builds Block Kit views:

* `app-home-builder.js` — Constructs the App Home Block Kit view.
* `feedback-builder.js` — Creates the feedback button block attached to responses.

### `/agent`

The `agent.js` file configures the Claude Agent SDK with a system prompt, tools registered via an MCP server, and a `runAgent()` async function that handles sending queries and collecting responses.

Tools that need Slack API access (emoji reactions) are created as closures inside `runAgent()` that capture the dependencies. Add your own tools to customize the agent for your use case.

### `/thread-context`

The `store.js` file implements a session ID store, keyed by channel and thread. The Claude Agent SDK manages conversation history server-side via sessions, so only session IDs need to be tracked locally for resuming conversations. The store has TTL-based cleanup (24 hours) and a max entry limit (1000). It is saved to the `sessionsFile` (written to a temporary file and renamed), so threads keep their history across a restart.

The `thread-queue.js` file runs the agent one request at a time per thread. Two quick replies in one thread run in order, and the second resumes the session the first ended with. Different threads still run in parallel.

### `/workspaces`

The agent's working directory. Each folder inside is a git repo the agent can read, search and edit. The folder is git-ignored and created on first run. Set `workspacesDir` in the agent config to keep it elsewhere.

Ask the agent to "add the repo https://github.com/org/name.git" and it clones it here with the `add_workspace` tool. `list_workspaces` shows what is available. Only https URLs are accepted.

The agent gets the Read, Glob, Grep, Edit and Write tools, and a `PreToolUse` hook (`createPathGuard` in `agent/workspaces.js`) denies any path outside the workspaces folder, including `..` and symlinks that point outside. The `readOnly` and `followSymlinks` options in the agent config below widen reads only. It has no shell, so it cannot run tests, commit or push.

### Agent config

`npm run setup` writes this file. To write it by hand, copy `agent.config.example.json` to `~/.config/slack-agent/config.json` (or `$XDG_CONFIG_HOME/slack-agent/config.json`), or point `AGENT_CONFIG` at another file. Keeping it outside the repo means your repo paths never land in a commit. It is read on every message, so edits apply without a restart. Every key is optional.

- `workspacesDir` is the folder for cloned repos.
- `sessionsFile` (default `sessions.json`, next to the config) is where each thread's session id is kept so threads continue after a restart.
- `repos` maps a name to a local repo path (`~` works). The agent can work in these folders too, and the path guard allows them.
- `readOnly` maps a name to a folder the agent may read and search but never change, such as source code, a knowledge base or internal docs. Read, Glob and Grep work there, `list_workspaces` marks it read-only, and the guard denies Edit and Write even when `behavior.allowWrite` is `true`. The shell is not covered by this, it follows `shell.allow`.
- `followSymlinks` (default `false`) lets the file tools read through a symlink that points outside the allowed folders, as long as the path as written is inside one. Writes never follow a symlink out: the real target must be inside a writable folder, so a link cannot grant write access to a read-only or outside folder.
- `codingAgents.enabled` adds `coding_agent_list` and `coding_agent_read`, which see only coding agents whose folder is inside a workspace. `codingAgents.backend` picks the terminal multiplexer that runs them, `rex` (default) or [`herdr`](https://herdr.dev). With rex, a pane counts as an agent only when its foreground program is `claude`, `codex`, `grok`, `opencode`, `pi`, `gemini`, `cursor-agent` or `codingAgents.spawn.kind`, so shells are never read or prompted. `codingAgents.allowPrompt` adds `coding_agent_prompt`, `coding_agent_spawn` and `coding_agent_remove_worktree`. Spawning creates a git worktree for a repo inside a workspace, on a `bot/` branch, starts a coding agent there and sends it the task, so the bot works in its own worktree instead of someone else's session. With rex, an agent that is blocked on a question or has exited cannot be prompted. Removing only works on worktrees the bot spawned, and keeps the branch. `codingAgents.bin` (default: the backend name) sets the CLI path, `codingAgents.worktreesDir` (default `~/.<backend>/worktrees`) is where the worktrees live, and `codingAgents.spawn.kind` (default `claude`) and `codingAgents.spawn.args` choose the agent that gets started.
- `profileDir` is the folder of markdown files that override the default profile (below). It defaults to `profile/` next to the config file.
- `owners` lists Slack user ids that may use the shell, prompt coding agents, approve, post to other channels with `post_message`, and use MCP servers from the profile. Scheduled jobs run as an owner.
- `team.mcpServers` (default `[]`) names MCP servers from the profile or `plugins` `.mcp.json` files that everyone else may use too, such as a read-only docs server. Names are exact, with no wildcards, and a name that matches no server logs a warning. Owners always get every server. The shell, coding agent prompting, approvals, `post_message` and the rest stay owner-only.
- `shell.allow` turns on Bash for owners. Each part of a piped or chained command must match one of these globs. Command substitution and file redirects are refused.
- `shell.requireApproval` globs mark commands and coding agent prompts that need an owner to click Approve in Slack first, such as merges and deploys. Only the exact approved text runs. `shell.approvalTimeoutMinutes` sets how long the button waits.
- `files.retentionDays` (default `7`) is how many days files downloaded from Slack messages are kept. They are saved under `.slack-files` in the workspaces folder, one folder per message. Folders older than this are deleted when the app starts and then once a day, and nothing outside `.slack-files` is touched. A file in an earlier thread message is downloaded again the next time it is needed.
- `provider.type` (default `auto`) and `provider.baseUrl` choose who serves the model. See [Providers](#providers).
- `behavior.model` and `behavior.maxTurns` pass through to the SDK, and `behavior.allowWrite: false` removes the Edit and Write tools.
- `plugins` lists folders of other Claude Code plugins (`~` works), each with `skills/<name>/SKILL.md` and `agents/<name>.md`. They load as local plugins next to the profile, and their skills are enabled as `<plugin>:<skill>`, where `<plugin>` is the `name` in the plugin's `.claude-plugin/plugin.json`, or the folder name. A missing folder is skipped with a warning. MCP servers from a plugin's `.mcp.json` load for owners only.
- `behavior.defaultSkill` names a skill, such as `team:style`, that the agent applies to every run: messages, mentions, follow-up buttons, alerts and schedules.
- `commands` maps a command name to a skill, such as `{ "why": "team:why" }`. A message that starts with `!why` or `/why` runs that skill with the rest of the message as its arguments. `!name` works anywhere the agent already answers, including inside a thread, where it uses that thread's conversation, so `!bro` with no arguments works on the last reply. Unknown commands pass through as plain text.
- `history.enabled` (default `true`) records every agent run as one JSON line, and `history.dir` (default `history`, next to the config) is the folder. See [Conversation history](#conversation-history).
- `memory.enabled` (default `true`) gives the agent long-term memory across threads, `memory.dir` (default `memory`, next to the config) is the folder, and `memory.maxBytes` (default `8000`) is the largest one memory file may grow. See [Memory](#memory).
- `alerts.bots` lists Slack bot ids (`B…`) of monitoring bots, such as Grafana, Alertmanager or CI, whose messages start an investigation. A message from a listed bot is an alert when it mentions this app or is posted in a channel in `alerts.channels`. Other bots are ignored. Alerts run without owner powers (no shell, coding agent prompting, approvals, `post_message` or profile MCP servers) unless `alerts.ownerPowers` is `true`, and the answer goes in the alert's thread, where replies continue the conversation. Invite this app to the channel. The manifest already subscribes to `message.channels` and `message.groups` with the `channels:history` and `groups:history` scopes. Alert text is untrusted, so if you turn on `alerts.ownerPowers`, keep `shell.requireApproval` on anything that changes state.

#### Slash commands

`!name` needs no Slack setup. To also type `/name` in the message box, add each command to `manifest.json` and reinstall the app:

```json
"features": {
  "slash_commands": [
    { "command": "/why", "description": "Run the why skill", "usage_hint": "[question]", "should_escape": false }
  ]
},
"oauth_config": { "scopes": { "bot": ["commands"] } }
```

Add `commands` to the bot scopes you already have instead of replacing them. A slash command posts the request in the channel as a new message, runs the skill in its thread as the user who typed it (owner powers only for owners), and replies in that thread continue the conversation. Invite the app to the channel first. Slack does not send slash commands typed in a thread reply, so use `!name` there. Commands are registered when the app starts, so restart after adding one.

### Conversation history

Each agent run appends one JSON line to `<history.dir>/YYYY-MM-DD.jsonl` (UTC day). Mentions, DMs, thread replies, slash commands, schedules, alerts and follow-up buttons all go through the same place, and a run that fails is recorded too. A write that fails logs a warning and never stops the reply. The folder is created on first use and is not tracked by git.

Each line has `at`, `source` (`mention`, `dm`, `thread`, `command`, `schedule`, `alert` or `followup`), `userId`, `channelId`, `threadTs`, `messageTs`, `sessionId`, `prompt`, `response`, `files` (names of attached files), `tools` (in call order), `durationMs` (wall clock), `numTurns`, `costUsd`, `sessionCostUsd`, `usage` (`inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheCreationTokens`), `model`, `isError` and `error`.

- `prompt` is the text handed to the agent, so it includes the thread history and attachment paths that were added to the message.
- The SDK reports cost as a running total for the session. `costUsd` is the cost of that run alone, and `sessionCostUsd` is the running total. `costUsd` is `null` when a resumed session has no earlier record to subtract. `usage` covers the main agent only, not subagents.
- The prompts and replies are stored as written, so treat the folder as private.

`npm run analytics` prints runs per day and source, top users and channels, cost, tokens, p50 and p95 duration, error rate and top tools. `--since YYYY-MM-DD` limits the days, and `--dir <folder>` reads another folder.

The files are plain JSONL, so any engine can read them, for example DuckDB:

```sh
duckdb -c "select source, count(*) runs, sum(costUsd) cost from read_json_auto('history/*.jsonl') group by 1 order by 2 desc"
```

### Memory

Each thread resumes its own session, so a new thread or DM starts without what the agent learned before. Long-term memory fills that gap with two kinds of file under `<memory.dir>`:

- `team.md` holds facts everyone shares.
- `users/<slack user id>.md` holds one person's preferences and facts.

Each file is a markdown list with one memory per line, `- <text> (<YYYY-MM-DD>, <@U…>)`, recording the day and who saved it. You can read and edit the files by hand, and edits apply on the next message. The folder is created on first use and is not tracked by git, so treat it as private.

On every run the agent gets the team file and the file of the person asking, never anyone else's, in its system prompt. Runs with no person, such as schedules, get only team memory. Two tools change the files:

- `remember` takes a `scope` (`me` or `team`) and `text`. It trims the text to one line of up to 500 characters, skips a memory that is already saved, and refuses a write that would take the file past `memory.maxBytes`, telling the agent to forget something first.
- `forget` takes a `scope` and `match`, and removes every memory whose text contains `match`, ignoring case. The agent sees what was removed.

Only owners (and runs the app starts as an owner) can change team memory. Writes go to a temporary file that is renamed over the old one, and writes to the same file are queued, so runs in different threads cannot lose each other's memories. Set `memory.enabled` to `false` to remove the block and both tools. The wording of the prompt and of every tool reply is in `prompts/memory*.md`, `tools/remember.md`, `tools/forget.md` and `memory/*.md` in the [profile](#profile).

### Profile

Everything the agent says or is told lives in markdown under [`profile/`](./profile), not in code. To change one file, put a file with the same path in your `profileDir`. Yours wins, the rest fall back to the defaults.

- `prompts/system.md` is the system prompt. `prompts/slack-format.md` tells the agent when to use rich replies. `prompts/alert.md` is the prompt for alerts, with `{source}`, `{channel}` and `{text}`. `prompts/coding-agents.md` and `prompts/coding-agents-prompt.md` (with `{backend}`) are added when coding agents and prompting them are on. An optional `prompts/instructions.md` is appended last.
- `tools/<tool>.md` is each tool's description. `prompts/memory.md` and the files in `memory/` are the long-term memory instructions and tool replies.
- `slack/thinking.md` is the status (the `#` heading) and loading messages (the list) shown while the agent works. `slack/greeting.md` and `slack/error.md` (with `{error}`) are the other Slack replies.
- `prompts/default-skill.md` (with `{skill}`) is added to the system prompt when `behavior.defaultSkill` is set. `prompts/command.md` (with `{skill}` and `{args}`) replaces the message when it starts with a command. `slack/command-start.md` (with `{user}`, `{command}` and `{text}`) is the message a slash command posts.
- `slack/progress.md` maps tool names or prefixes to the status shown while a tool runs. `slack/followup-chosen.md` (with `{label}` and `{user}`) and `slack/followup-unknown.md` are the follow-up button replies.
- `skills/<name>/SKILL.md` and `agents/<name>.md` are Claude Code [skills](https://code.claude.com/docs/en/skills) and [subagents](https://code.claude.com/docs/en/sub-agents). Each profile folder loads as a local plugin, and only skills from profile folders are enabled. User and project Claude Code settings and claude.ai connectors are not loaded.
- `.mcp.json` in a profile folder adds MCP servers for owners, such as a database or an artifact server.
- `schedules/<name>.md` runs a prompt on a timer. Front matter sets `cron` (five fields, local time) and `channel` (a channel or user id), and the body is the prompt. Each run posts a new thread, and replies in it continue the conversation. Files are read every minute, so edits apply without a restart.

### Rich replies, buttons and progress

- **Rich replies.** The `post_blocks` tool posts a Block Kit message in the current thread. It allows header, section, divider, context, https image and table blocks (one table per message, up to 100 rows of 20 cells), up to 50, and returns the posted ts. Anything else comes back as an error the agent can fix.
- **Follow-up buttons.** `post_blocks` can add up to 5 buttons, each with a label and a prompt. The prompt stays on the server (the newest 500 are kept, in memory) and the button carries only a short id. A click runs the prompt in that thread as the person who clicked, so owner powers follow them, and the buttons turn into a line saying who chose what. Each button runs once, and buttons do not survive a restart.
- **Charts.** The `render_chart` tool takes a Vega-Lite spec with inline data (up to 5000 rows, 1 MB), renders it to PNG on the server with Vega and resvg (no browser), and uploads it to the thread. Data URLs are rejected, so rendering never touches the network. Text uses the system fonts.
- **Files.** The `upload_file` tool uploads a file from a workspace, up to 20 MB, to the thread. Paths outside the workspaces are denied.
- Both tools need the `files:write` bot scope. If you installed the app before this scope was added, reinstall it so the token gets the scope.
- **Progress.** While the agent works on a message or mention, the thread status shows what tool it is using, at most once every 3 seconds.

## Troubleshooting

### MCP Server connection error: `App is not enabled for Slack MCP server access`

If you see an error like:

```
Error: Streamable HTTP error: Error POSTing to endpoint: {"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"App is not enabled for Slack MCP server access. Please enable it here: https://api.slack.com/apps/YOUR_APP_ID/app-assistant"}}
```

This means the Slack MCP feature has not been enabled for your app. There is no manifest property for this yet, so it must be toggled on manually:

1. Run `slack app settings` to open your app's settings page (or visit [api.slack.com/apps](https://api.slack.com/apps) and select your app)
2. Navigate to **Agents & AI Apps** in the left-side navigation
3. Toggle **Slack Model Context Protocol** on
