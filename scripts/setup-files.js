import path from 'node:path';

import { parseCron } from '../agent/schedules.js';

export const PROVIDER_KEYS = { anthropic: 'ANTHROPIC_API_KEY', anyrouter: 'ANYROUTER_API_KEY' };

/** @typedef {'terminal' | 'launchd' | 'systemd' | 'docker'} Target */

/**
 * @typedef {Object} Ask - How the interview talks to the person. Replaceable in tests.
 * @property {(question: string, fallback?: string, check?: (value: string) => string | null) => Promise<string>} text
 * @property {(question: string, fallback?: string[], check?: (value: string) => string | null) => Promise<string[]>} list
 * @property {(question: string, fallback: boolean) => Promise<boolean>} yes
 * @property {(question: string, options: [value: string, label: string][]) => Promise<string>} choose - The first option is the default.
 */

/**
 * @typedef {Object} Answers
 * @property {string} name
 * @property {string} description
 * @property {string[]} owners
 * @property {Target} target
 * @property {'auto' | 'anthropic' | 'claude-code' | 'anyrouter'} provider
 * @property {string} model
 * @property {Record<string, string>} repos
 * @property {Record<string, string>} readOnly
 * @property {boolean} allowWrite
 * @property {string[]} shellAllow
 * @property {string[]} shellApproval
 * @property {'none' | 'rex' | 'herdr'} codingAgents
 * @property {string} about
 * @property {string} rules
 * @property {{ name: string, cron: string, channel: string, prompt: string } | null} schedule
 */

/** @param {string} value */
const required = (value) => (value ? null : 'Please enter a value.');

/** @param {string} value */
const slackUser = (value) => (/^[UW][A-Z0-9]{6,}$/.test(value) ? null : `${value} is not a Slack user id (U…).`);

/** @param {string} value */
const slackChannel = (value) =>
  /^[CGDUW][A-Z0-9]{6,}$/.test(value) ? null : `${value} is not a Slack channel or user id (C… or U…).`;

/** @param {string} value */
const botName = (value) => (/[a-z0-9]/i.test(value) && value.length <= 35 ? null : 'Use 1 to 35 characters.');

/** @param {string} value */
const folder = (value) =>
  value.startsWith('/') || value.startsWith('~/') ? null : `${value} must start with / or ~/.`;

/** @param {string} value */
function cron(value) {
  try {
    parseCron(value);
    return null;
  } catch (e) {
    return /** @type {Error} */ (e).message;
  }
}

/**
 * @param {string} value
 * @returns {string} Lowercase words joined by hyphens, safe in file and service names.
 */
export function slug(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * @param {string[]} folders
 * @returns {Record<string, string>} Each folder by a unique name taken from its last part.
 */
export function nameFolders(folders) {
  /** @type {Record<string, string>} */
  const named = {};
  for (const dir of folders) {
    const folderName = path.basename(dir).replace(/[^A-Za-z0-9._-]+/g, '-');
    const base = folderName.replace(/^[^A-Za-z0-9]+/, '') || 'repo';
    let name = base;
    for (let i = 2; name in named; i++) name = `${base}-${i}`;
    named[name] = dir;
  }
  return named;
}

/**
 * @param {Ask} ask
 * @param {Target} platformTarget - The background service this machine supports.
 * @returns {Promise<Answers>}
 */
export async function interview(ask, platformTarget) {
  const name = await ask.text('Bot name in Slack', 'Coding Agent', botName);
  const description = await ask.text('One line about the bot', 'An AI agent that works on your repos from Slack');
  const owners = await ask.list('Slack user ids of the owners (profile > ... > Copy member ID)', [], slackUser);

  /** @type {[Target, string][]} */
  const targets = [
    [platformTarget, platformTarget === 'launchd' ? 'macOS background service' : 'Linux user service'],
    ['docker', 'Docker Compose'],
    ['terminal', 'only from a terminal, with npm start'],
  ];
  const target = /** @type {Target} */ (await ask.choose('How will it run?', targets));

  const provider = /** @type {Answers['provider']} */ (
    await ask.choose('Who serves the model?', [
      ['auto', 'detect: Anthropic key, then AnyRouter key, then the Claude Code login on this machine'],
      ['anthropic', 'Claude API key'],
      ['anyrouter', 'AnyRouter key (anyrouter.dev)'],
      ['claude-code', 'the Claude Code login on this machine'],
    ])
  );
  const model = await ask.text('Model (an alias such as sonnet follows new versions, or an exact id)', 'sonnet');

  const local = target !== 'docker';
  const repos = local ? await ask.list('Local repo folders it may work in', [], folder) : [];
  const readOnly = local ? await ask.list('Folders it may only read, such as docs', [], folder) : [];
  const allowWrite = await ask.yes('May it edit files in its workspaces?', true);

  const shellAllow = owners.length ? await ask.list('Shell commands owners may run, as globs (empty: no shell)') : [];
  const shellApproval = shellAllow.length
    ? await ask.list('Commands that also need a click on Approve', ['git push*', 'gh pr merge *', '*deploy*'])
    : [];
  const codingAgents = /** @type {Answers['codingAgents']} */ (
    local && owners.length
      ? await ask.choose('Hand long tasks to coding agents in a terminal multiplexer?', [
          ['none', 'no'],
          ['rex', 'yes, with rex'],
          ['herdr', 'yes, with herdr'],
        ])
      : 'none'
  );

  const about = await ask.text('What does your team do, and what should the bot help with?');
  const rules = await ask.text('Rules it must always follow');

  let schedule = null;
  if (await ask.yes('Add a scheduled job?', false)) {
    schedule = {
      name: slug(await ask.text('Job name', 'daily-summary', botName)),
      cron: await ask.text('When, as cron in local time', '0 9 * * 1-5', cron),
      channel: await ask.text('Channel or user id to post in', undefined, slackChannel),
      prompt: await ask.text('What should it do?', undefined, required),
    };
  }

  return {
    name,
    description,
    owners,
    target,
    provider,
    model,
    repos: nameFolders(repos),
    readOnly: nameFolders(readOnly),
    allowWrite,
    shellAllow,
    shellApproval,
    codingAgents,
    about,
    rules,
    schedule,
  };
}

/**
 * @param {Answers} answers
 * @returns {Record<string, unknown>} The content of config.json.
 */
export function buildConfig(answers) {
  return {
    owners: answers.owners,
    repos: answers.repos,
    readOnly: answers.readOnly,
    provider: { type: answers.provider },
    behavior: { ...(answers.model && { model: answers.model }), allowWrite: answers.allowWrite },
    shell: { allow: answers.shellAllow, requireApproval: answers.shellApproval },
    ...(answers.codingAgents !== 'none' && {
      codingAgents: { enabled: true, allowPrompt: true, backend: answers.codingAgents },
    }),
  };
}

/**
 * @param {Record<string, any>} manifest - The manifest.json in this repo.
 * @param {Answers} answers
 * @returns {Record<string, any>} The same app under the chosen name.
 */
export function buildManifest(manifest, { name, description }) {
  return {
    ...manifest,
    display_information: { ...manifest.display_information, name, description: description.slice(0, 140) },
    features: { ...manifest.features, bot_user: { ...manifest.features.bot_user, display_name: name } },
  };
}

/**
 * @param {string} template - Text with `{{NAME}}` placeholders.
 * @param {Record<string, string>} vars
 * @param {(value: string) => string} [quote]
 * @returns {string}
 */
export function fillTemplate(template, vars, quote = (value) => value) {
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name) => {
    if (!(name in vars)) throw new Error(`Template needs ${name}`);
    return quote(vars[name]);
  });
}

/** @param {string} value */
const escapeXml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** @param {string} value */
const escapeUnit = (value) => value.replaceAll('%', '%%');

/**
 * @typedef {Object} SetupFile
 * @property {string} file - Path inside the config folder.
 * @property {string} content
 */

/**
 * @param {Answers} answers
 * @param {Object} context
 * @param {Record<string, any>} context.manifest
 * @param {(name: string) => string} context.template - Reads a file from deploy/templates.
 * @param {Record<string, string>} context.paths - Values for the service templates.
 * @returns {SetupFile[]}
 */
export function buildFiles(answers, { manifest, template, paths }) {
  /** @param {unknown} value */
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const files = [
    { file: 'config.json', content: json(buildConfig(answers)) },
    { file: 'manifest.json', content: json(buildManifest(manifest, answers)) },
  ];

  if (answers.about || answers.rules) {
    const vars = { ABOUT: answers.about || 'Not described yet.', RULES: answers.rules || 'None yet.' };
    files.push({
      file: 'profile/prompts/instructions.md',
      content: fillTemplate(template('instructions.md'), vars),
    });
  }
  if (answers.schedule) {
    const { name, cron: when, channel, prompt } = answers.schedule;
    files.push({
      file: `profile/schedules/${name}.md`,
      content: `---\ncron: ${when}\nchannel: ${channel}\n---\n\n${prompt}\n`,
    });
  }

  const vars = { ...paths, NAME: answers.name, LABEL: serviceLabel(answers.name) };
  if (answers.target === 'launchd') {
    const content = fillTemplate(template('launchd.plist'), vars, escapeXml);
    files.push({ file: `deploy/${vars.LABEL}.plist`, content });
  }
  if (answers.target === 'systemd') {
    const content = fillTemplate(template('systemd.service'), vars, escapeUnit);
    files.push({ file: `deploy/${vars.LABEL}.service`, content });
  }
  return files;
}

/**
 * @param {string} name
 * @returns {string}
 */
export function serviceLabel(name) {
  return `slack-agent-${slug(name)}`;
}

/**
 * @param {Target} target
 * @param {string} label
 * @param {string} dir - The config folder.
 * @returns {string[]} Commands that start the bot.
 */
export function startCommands(target, label, dir) {
  if (target === 'launchd') {
    return [
      `cp "${dir}/deploy/${label}.plist" ~/Library/LaunchAgents/`,
      `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${label}.plist`,
    ];
  }
  if (target === 'systemd') {
    return [
      `mkdir -p ~/.config/systemd/user && cp "${dir}/deploy/${label}.service" ~/.config/systemd/user/`,
      `systemctl --user daemon-reload && systemctl --user enable --now ${label}`,
      'loginctl enable-linger',
    ];
  }
  if (target === 'docker') return [`SLACK_AGENT_DIR="${dir}" docker compose -f deploy/compose.yaml up -d --build`];
  return [`AGENT_CONFIG="${dir}/config.json" npm start`];
}
