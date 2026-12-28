# Customization

This repo holds the general bot. Everything about your team lives in a separate config folder, `~/.config/slack-agent` by default. You do not need to fork or edit the code to fit the bot to your workflow, and you can update it without conflicts.

```
~/.config/slack-agent/
  config.json            what the bot may do: owners, repos, shell, model, commands
  profile/
    prompts/             what it knows and how it behaves
    schedules/           what it does on a timer
    skills/              step-by-step workflows
    agents/              subagents for focused work
    tools/, slack/       wording of tools and Slack messages
    .mcp.json            connections to your other systems
```

A file in your `profile/` replaces the file with the same path in the repo's [`profile/`](../profile). Everything you leave out keeps its default.

## Start

`npm run setup` asks questions and writes the first version. To begin from a working example instead of an empty folder, copy it in. Files you already have are kept:

```sh
mkdir -p ~/.config/slack-agent/profile
cp -Rn examples/profile/. ~/.config/slack-agent/profile/
```

Then replace the example text with your own.

## Which part to change

| You want to | Change |
|---|---|
| Tell it about your team, rules and tone | `profile/prompts/instructions.md` |
| Send each kind of request to the right place | The routing table in `instructions.md` |
| Teach it a workflow, such as triage or release notes | `profile/skills/<name>/SKILL.md` |
| Start a workflow with `!name` | `commands` in `config.json` |
| Run something every morning | `profile/schedules/<name>.md` |
| Connect a tracker, database or docs | `profile/.mcp.json`, and `team.mcpServers` for people who are not owners |
| Let it run your own scripts | `shell.allow`, with `shell.requireApproval` for risky ones |
| React to monitoring alerts | `alerts` in `config.json` and `profile/prompts/alert.md` |
| Hand long tasks to coding agents | `codingAgents` in `config.json` |
| Change the model or who serves it | `behavior.model` and `provider` |
| Share skills between several bots | `plugins` in `config.json` |

Every option is described in the README under [Agent config](../README.md#agent-config) and [Profile](../README.md#profile).

## Example: a release notes workflow

1. The steps are in [`examples/profile/skills/release-notes/SKILL.md`](../examples/profile/skills/release-notes/SKILL.md).
2. A command in `config.json` starts it. The part before the colon is the plugin name, which is the folder name `profile` unless you add a `.claude-plugin/plugin.json`:

   ```json
   "commands": { "notes": "profile:release-notes" }
   ```

3. `!notes my-app` in Slack runs it.
4. [`examples/profile/schedules/weekly-notes.md`](../examples/profile/schedules/weekly-notes.md) runs it every Friday. Set your own channel id first.

## Keep it private

Your config folder describes how your team works, so keep it out of public repos. You can track it in a private git repo with this `.gitignore`:

```
*
!.gitignore
!config.json
!profile/
!profile/**
```

This leaves out sessions, history, memory and logs. Never put tokens in these files. Keep them in `.env`.

## When config is not enough

If you need a new kind of tool or Slack event, change the code in a way that is useful to everyone, make it an option in `agent/config.js`, and keep your own values in your config folder.
