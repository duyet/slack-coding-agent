# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## What This Is

A Slack agent built with Bolt for JavaScript and the **Claude Agent SDK**. It works on local and cloned git repos, controls coding agents through rex or herdr, runs an allow-listed shell with Slack approval for risky commands, and runs scheduled prompts. Behavior is configured, not coded. See the README sections "Agent config" and "Profile".

## Public repo

This code is public. Never commit employer or product names, hostnames, internal repo or channel names, Slack user ids, or personal paths, not even in tests, examples or commit messages. Personal settings belong in `~/.config/slack-agent/` (`config.json` and `profile/`), which is outside the repo. Before committing, grep the diff for internal names and run `gitleaks git --staged`.

## Configuration, not code

- Everything the agent says or is told (prompts, tool descriptions, Slack messages) lives in `profile/**/*.md` and is read through `createProfile`. Never put that text in a JS string. Add a profile file and list it in the "ships every file" test in `tests/agent/profile.test.js`.
- Options a user would change go in the zod schema in `agent/config.js`. Unknown keys are rejected on purpose.
- Only owners (`config.owners`) get the shell, coding agent prompting, approvals and profile MCP servers. Keep new powerful tools behind the same `isOwner` check.

## Slack Plugin

To install the Slack plugin for your coding agent, follow [Claude Code, Codex, Cursor, and Other Coding Agents](./README.md#claude-code-codex-cursor-and-other-coding-agents) in the README.

## Before you finish

Run `npm run lint`, `npm run check`, and `npm test`. CI runs the same on every PR.

## Code Style

- JSDoc + TypeScript validation (`npm run check`)
- Kebab-case filenames
- No code comments. Make the code explain itself with clear names, tests, or types. Put the reason for a change in the PR description.
