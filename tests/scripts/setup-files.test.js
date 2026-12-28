import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parseConfig } from '../../agent/config.js';
import { parseSchedule } from '../../agent/schedules.js';
import { buildFiles, interview, nameFolders, startCommands } from '../../scripts/setup-files.js';

const REPO = path.resolve(import.meta.dirname, '../..');
const context = {
  manifest: JSON.parse(readFileSync(path.join(REPO, 'manifest.json'), 'utf8')),
  template: (/** @type {string} */ name) => readFileSync(path.join(REPO, 'deploy/templates', name), 'utf8'),
  paths: { NODE: '/opt/node', REPO: '/srv/a & b', CONFIG: '/cfg/config.json', LOG: '/cfg/agent.log', PATH: '/bin' },
};

/**
 * Answer questions by the first key their text contains, else accept the default.
 * @param {Record<string, any>} replies
 * @returns {{ ask: import('../../scripts/setup-files.js').Ask, asked: string[] }}
 */
function scripted(replies) {
  /** @type {string[]} */
  const asked = [];
  const reply = (/** @type {string} */ question, /** @type {any} */ fallback) => {
    asked.push(question);
    const key = Object.keys(replies).find((part) => question.includes(part));
    return key === undefined ? fallback : replies[key];
  };
  return {
    asked,
    ask: {
      text: async (question, fallback = '') => reply(question, fallback),
      list: async (question, fallback = []) => reply(question, fallback),
      yes: async (question, fallback) => reply(question, fallback),
      choose: async (question, options) => reply(question, options[0][0]),
    },
  };
}

describe('setup', () => {
  it('gives a safe config when every default is accepted', async () => {
    const answers = await interview(scripted({}).ask, 'launchd');
    const files = buildFiles(answers, context);
    const config = parseConfig(JSON.parse(files[0].content), '/cfg');
    assert.deepStrictEqual(config.owners, []);
    assert.deepStrictEqual(config.shell.allow, []);
    assert.strictEqual(config.codingAgents.enabled, false);
    assert.strictEqual(config.provider.type, 'auto');
    assert.strictEqual(config.behavior.model, 'sonnet');
  });

  it('never offers the shell or coding agents without an owner to hold them', async () => {
    const { ask, asked } = scripted({});
    await interview(ask, 'systemd');
    assert.ok(!asked.some((question) => /Shell|coding agents/.test(question)));
  });

  it('skips host folders for Docker, where they do not exist', async () => {
    const { ask, asked } = scripted({ 'How will it run': 'docker', owners: ['U0000000001'] });
    const files = buildFiles(await interview(ask, 'launchd'), context);
    assert.ok(!asked.some((question) => /folders/i.test(question)));
    assert.ok(!files.some(({ file }) => file.startsWith('deploy/')));
  });

  it('writes a config, instructions and a schedule the bot can load', async () => {
    const { ask } = scripted({
      'Bot name': 'Ops Helper',
      owners: ['U0000000001'],
      'Local repo': ['~/code/app', '~/old/app'],
      'Shell commands': ['git *'],
      'coding agents': 'rex',
      'What does your team do': 'We build a shop.',
      'Add a scheduled job': true,
      'Channel or user id': 'C0000000001',
      'What should it do': 'Summarize open PRs.',
    });
    const files = buildFiles(await interview(ask, 'launchd'), context);
    const content = (/** @type {string} */ name) => files.find(({ file }) => file === name)?.content ?? '';

    const config = parseConfig(JSON.parse(content('config.json')), '/cfg');
    assert.deepStrictEqual(Object.keys(config.repos), ['app', 'app-2']);
    assert.strictEqual(config.codingAgents.allowPrompt, true);
    assert.ok(config.shell.requireApproval.includes('git push*'));
    assert.match(content('profile/prompts/instructions.md'), /We build a shop\./);
    const schedule = parseSchedule('daily-summary', content('profile/schedules/daily-summary.md'));
    assert.strictEqual(schedule.prompt, 'Summarize open PRs.');
    const manifest = JSON.parse(content('manifest.json'));
    assert.strictEqual(manifest.features.bot_user.display_name, 'Ops Helper');
    assert.deepStrictEqual(manifest.oauth_config, context.manifest.oauth_config);
    assert.match(content('deploy/slack-agent-ops-helper.plist'), /\/srv\/a &amp; b/);
  });

  it('keeps names valid for folders with unusual characters', () => {
    assert.deepStrictEqual(nameFolders(['/a/.dot files']), { 'dot-files': '/a/.dot files' });
  });

  it('starts every target with the chosen config folder', () => {
    for (const target of /** @type {const} */ (['terminal', 'launchd', 'systemd', 'docker'])) {
      assert.ok(startCommands(target, 'slack-agent-x', '/my cfg').some((command) => command.includes('/my cfg')));
    }
  });
});
