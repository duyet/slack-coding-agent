# Deployment

Run `npm run setup` first. It writes your config and prints the commands for the way you chose to run the bot. Before the first start, run `npm run setup -- --check`.

The bot connects out to Slack over Socket Mode, so it needs no public URL and no open port. Run one copy per Slack app: two copies split the messages between them and run every schedule twice.

## Which one to choose

| Run it with | Good for | Limits |
|---|---|---|
| launchd (macOS) | Your own Mac, local repos, coding agents | Stops when you log out |
| systemd (Linux) | A server or workstation | |
| Docker Compose | A server, isolated from the host | No local repos or coding agents unless you add them |

## launchd

```sh
cp ~/.config/slack-agent/deploy/slack-agent-<name>.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/slack-agent-<name>.plist
```

- Log: `~/.config/slack-agent/agent.log`. It is not rotated.
- Restart: `launchctl kickstart -k gui/$(id -u)/slack-agent-<name>`
- Remove: `launchctl bootout gui/$(id -u)/slack-agent-<name>`

## systemd

```sh
mkdir -p ~/.config/systemd/user
cp ~/.config/slack-agent/deploy/slack-agent-<name>.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now slack-agent-<name>
loginctl enable-linger
```

`enable-linger` keeps it running after you log out. Logs: `journalctl --user -u slack-agent-<name> -f`.

## Docker Compose

```sh
SLACK_AGENT_DIR="$HOME/.config/slack-agent" docker compose -f deploy/compose.yaml up -d --build
```

- The config folder is mounted at `/config`. Config, memory, history, cloned repos and sessions live there, so they survive a rebuild. It must be writable by user id 1000.
- Use an API key. For the Claude Code login, run `claude setup-token` on your machine and set `CLAUDE_CODE_OAUTH_TOKEN` in `.env`.
- To give it a repo from the host, add a volume and list the path inside the container under `repos`.
- The container is healthy while the bot is connected to Slack.

## Health

The bot writes the time to `heartbeat` in the config folder every minute while it is connected to Slack. If the file is more than 5 minutes old, restart the bot.

## Update

```sh
git pull
npm install
```

Then restart the service, or run the Compose command again. Changes to `config.json` and `profile/` apply without a restart. Changes to `.env` need one.

The service files hold the full path of Node.js. If you change your Node.js version with a tool such as nvm, run `npm run setup -- --force` again, or edit the path.

## Security

- Owners can run every command in `shell.allow`. Start with a short list and put anything that changes shared systems in `shell.requireApproval`.
- Keep `.env`, `memory/` and `history/` private. History holds full prompts and replies.
- Everyone in the workspace who can message the bot can read what its workspaces hold. List only repos they may see.
