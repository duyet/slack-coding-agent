import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { configFilePath, expandPath, parseConfig } from '../agent/config.js';
import { resolveProvider } from '../agent/provider.js';
import { buildFiles, interview, PROVIDER_KEYS, serviceLabel, startCommands } from './setup-files.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {import('node:readline/promises').Interface} terminal
 * @returns {import('./setup-files.js').Ask}
 */
function terminalAsk(terminal) {
  /** @type {import('./setup-files.js').Ask['text']} */
  async function text(question, fallback = '', check = () => null) {
    while (true) {
      const typed = (await terminal.question(`${question}${fallback ? ` [${fallback}]` : ''}: `)).trim();
      const value = typed || fallback;
      const problem = check(value);
      if (!problem) return value;
      console.log(`  ${problem}`);
    }
  }

  /** @param {string} value */
  const split = (value) =>
    value
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

  return {
    text,
    async list(question, fallback = [], check = () => null) {
      const problems = (/** @type {string} */ value) => split(value).map(check).find(Boolean) ?? null;
      return split(await text(`${question}, separated by commas`, fallback.join(', '), problems));
    },
    async yes(question, fallback) {
      const check = (/** @type {string} */ value) => (/^(y|yes|n|no)$/i.test(value) ? null : 'Answer y or n.');
      return /^y/i.test(await text(`${question} (y/n)`, fallback ? 'y' : 'n', check));
    },
    async choose(question, options) {
      console.log(question);
      for (const [i, [, label]] of options.entries()) console.log(`  ${i + 1}. ${label}`);
      const check = (/** @type {string} */ value) =>
        options[Number(value) - 1] ? null : `Enter a number from 1 to ${options.length}.`;
      return options[Number(await text('Number', '1', check)) - 1][0];
    },
  };
}

/**
 * Write a file, keeping a dated copy of the one it replaces.
 * @param {string} file
 * @param {string} content
 */
function writeKeepingOld(file, content) {
  mkdirSync(path.dirname(file), { recursive: true });
  if (existsSync(file)) {
    const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(file, backup);
    console.log(`  kept the old file as ${backup}`);
  }
  writeFileSync(file, content, { mode: 0o600 });
  console.log(`  wrote ${file}`);
}

/**
 * @param {string} configFile
 * @returns {string[]} What still has to be fixed before the bot can start.
 */
function findProblems(configFile) {
  if (!existsSync(configFile)) return [`${configFile} does not exist. Run npm run setup.`];
  const envFile = path.join(REPO, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const problems = [];
  const config = parseConfig(JSON.parse(readFileSync(configFile, 'utf8')), path.dirname(configFile));
  try {
    const { name } = resolveProvider(config.provider, config.behavior.model);
    console.log(`Provider: ${name}`);
  } catch (e) {
    problems.push(/** @type {Error} */ (e).message);
  }
  if (!process.env.SLACK_BOT_TOKEN?.startsWith('xoxb-')) problems.push('Set SLACK_BOT_TOKEN (xoxb-…) in .env.');
  if (!process.env.SLACK_APP_TOKEN?.startsWith('xapp-')) problems.push('Set SLACK_APP_TOKEN (xapp-…) in .env.');
  for (const dir of [...Object.values(config.repos), ...Object.values(config.readOnly)]) {
    if (!existsSync(dir)) problems.push(`The folder ${dir} does not exist.`);
  }
  return problems;
}

/** @param {string} dir */
async function setUp(dir) {
  const terminal = createInterface({ input: stdin, output: stdout });
  console.log('Press Enter to accept the value in brackets. Nothing is written until the last question.\n');
  const answers = await interview(terminalAsk(terminal), process.platform === 'darwin' ? 'launchd' : 'systemd');
  terminal.close();

  const files = buildFiles(answers, {
    manifest: JSON.parse(readFileSync(path.join(REPO, 'manifest.json'), 'utf8')),
    template: (name) => readFileSync(path.join(REPO, 'deploy', 'templates', name), 'utf8'),
    paths: {
      NODE: process.execPath,
      REPO,
      CONFIG: path.join(dir, 'config.json'),
      LOG: path.join(dir, 'agent.log'),
      PATH: [path.dirname(process.execPath), `${homedir()}/.local/bin`, '/opt/homebrew/bin', '/usr/local/bin']
        .concat('/usr/bin', '/bin', '/usr/sbin', '/sbin')
        .join(':'),
    },
  });
  parseConfig(JSON.parse(files[0].content), dir);

  console.log('');
  for (const { file, content } of files) writeKeepingOld(path.join(dir, file), content);
  const envFile = path.join(REPO, '.env');
  if (!existsSync(envFile)) writeKeepingOld(envFile, readFileSync(path.join(REPO, '.env.sample'), 'utf8'));

  const key = answers.provider in PROVIDER_KEYS && PROVIDER_KEYS[/** @type {'anyrouter'} */ (answers.provider)];
  const steps = [
    `Create the Slack app at https://api.slack.com/apps/new from ${path.join(dir, 'manifest.json')}`,
    `Put SLACK_BOT_TOKEN and SLACK_APP_TOKEN${key ? ` and ${key}` : ''} in ${envFile}`,
    `Check it: npm run setup -- --check --dir "${dir}"`,
    ...startCommands(answers.target, serviceLabel(answers.name), dir),
  ];
  console.log(`\nNext:\n${steps.map((step, i) => `  ${i + 1}. ${step}`).join('\n')}\n\nMore in docs/deployment.md.`);
}

async function main() {
  const { values } = parseArgs({
    options: { dir: { type: 'string' }, force: { type: 'boolean' }, check: { type: 'boolean' } },
  });
  const dir = values.dir ? expandPath(values.dir, process.cwd()) : path.dirname(configFilePath());
  const configFile = path.join(dir, 'config.json');

  if (values.check) {
    const problems = findProblems(configFile);
    for (const problem of problems) console.error(`- ${problem}`);
    if (problems.length === 0) console.log('Ready to start.');
    process.exitCode = problems.length ? 1 : 0;
    return;
  }
  if (existsSync(configFile) && !values.force) {
    console.error(`${configFile} already exists. Use --dir for another bot, or --force to replace it (a copy is kept).`);
    process.exitCode = 1;
    return;
  }
  if (!stdin.isTTY) {
    console.error('Setup asks questions, so run it in a terminal.');
    process.exitCode = 1;
    return;
  }
  await setUp(dir);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
