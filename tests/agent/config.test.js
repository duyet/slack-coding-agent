import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { defaultConfigFile, parseConfig } from '../../agent/config.js';

describe('parseConfig', () => {
  let dir;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'config-test-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('defaults to cloned workspaces only, coding agents off with rex and write tools on', () => {
    const config = parseConfig({}, dir);
    assert.strictEqual(config.workspacesDir, path.join(dir, 'workspaces'));
    assert.deepStrictEqual(config.repos, {});
    assert.deepStrictEqual(config.readOnly, {});
    assert.strictEqual(config.followSymlinks, false);
    assert.deepStrictEqual(config.codingAgents, {
      enabled: false,
      allowPrompt: false,
      backend: 'rex',
      bin: 'rex',
      worktreesDir: path.join(homedir(), '.rex/worktrees'),
      spawn: { kind: 'claude', args: [] },
    });
    assert.strictEqual(config.behavior.allowWrite, true);
  });

  it('names the CLI and worktrees folder after the chosen backend', () => {
    const { codingAgents } = parseConfig({ codingAgents: { backend: 'herdr' } }, dir);
    assert.strictEqual(codingAgents.bin, 'herdr');
    assert.strictEqual(codingAgents.worktreesDir, path.join(homedir(), '.herdr/worktrees'));
    assert.throws(() => parseConfig({ codingAgents: { backend: 'tmux' } }, dir));
  });

  it('takes a CLI path, expands the worktrees folder and takes spawn options', () => {
    const { codingAgents } = parseConfig(
      { codingAgents: { bin: '/opt/rex', worktreesDir: 'trees', spawn: { kind: 'codex', args: ['--yolo'] } } },
      dir,
    );
    assert.strictEqual(codingAgents.bin, '/opt/rex');
    assert.strictEqual(codingAgents.worktreesDir, path.join(dir, 'trees'));
    assert.deepStrictEqual(codingAgents.spawn, { kind: 'codex', args: ['--yolo'] });
    assert.throws(() => parseConfig({ codingAgents: { spawn: { knd: 'x' } } }, dir));
  });

  it('keeps sessions in a file next to the config unless told otherwise', () => {
    assert.strictEqual(parseConfig({}, dir).sessionsFile, path.join(dir, 'sessions.json'));
    assert.strictEqual(
      parseConfig({ sessionsFile: '~/state/s.json' }, dir).sessionsFile,
      path.join(homedir(), 'state/s.json'),
    );
  });

  it('defaults to no extra plugins, no commands and no default skill', () => {
    const config = parseConfig({}, dir);
    assert.deepStrictEqual(config.plugins, []);
    assert.deepStrictEqual(config.commands, {});
    assert.strictEqual(config.behavior.defaultSkill, undefined);
  });

  it('expands plugin folders and keeps commands and the default skill', () => {
    const config = parseConfig(
      { plugins: ['~/plugins/team', 'local'], commands: { why: 'team:why' }, behavior: { defaultSkill: 'team:style' } },
      dir,
    );
    assert.deepStrictEqual(config.plugins, [path.join(homedir(), 'plugins/team'), path.join(dir, 'local')]);
    assert.deepStrictEqual(config.commands, { why: 'team:why' });
    assert.strictEqual(config.behavior.defaultSkill, 'team:style');
  });

  it('rejects command names Slack could not route', () => {
    assert.throws(() => parseConfig({ commands: { 'Why Now': 'team:why' } }, dir));
  });

  it('expands ~ and resolves relative repo paths against the config folder', () => {
    const config = parseConfig({ repos: { home: '~/code', rel: '../other' } }, dir);
    assert.strictEqual(config.repos.home, path.join(homedir(), 'code'));
    assert.strictEqual(config.repos.rel, path.resolve(dir, '../other'));
  });

  it('expands read-only folders like repos and takes followSymlinks as a boolean', () => {
    const config = parseConfig({ readOnly: { docs: '~/docs', rel: '../shared' }, followSymlinks: true }, dir);
    assert.deepStrictEqual(config.readOnly, {
      docs: path.join(homedir(), 'docs'),
      rel: path.resolve(dir, '../shared'),
    });
    assert.strictEqual(config.followSymlinks, true);
    assert.throws(() => parseConfig({ followSymlinks: 'yes' }, dir));
    assert.throws(() => parseConfig({ readOnly: { '../x': '/tmp' } }, dir));
  });

  it('puts the profile override folder next to the config file', () => {
    assert.strictEqual(parseConfig({}, dir).profileDir, path.join(dir, 'profile'));
  });

  it('rejects unknown keys and repo names that could escape a folder', () => {
    assert.throws(() => parseConfig({ codingAgents: { enabeld: true } }, dir));
    assert.throws(() => parseConfig({ herdr: { enabled: true } }, dir));
    assert.throws(() => parseConfig({ repos: { '../x': '/tmp' } }, dir));
  });

  it('listens to no alert bots unless they are listed', () => {
    assert.deepStrictEqual(parseConfig({}, dir).alerts, { bots: [], channels: [], ownerPowers: false });
    const config = parseConfig({ alerts: { bots: ['B1'], channels: ['C1'] } }, dir);
    assert.deepStrictEqual(config.alerts, { bots: ['B1'], channels: ['C1'], ownerPowers: false });
    assert.throws(() => parseConfig({ alerts: { bot: ['B1'] } }, dir));
  });

  it('keeps downloaded Slack files for a week unless told otherwise', () => {
    assert.deepStrictEqual(parseConfig({}, dir).files, { retentionDays: 7 });
    assert.deepStrictEqual(parseConfig({ files: { retentionDays: 1 } }, dir).files, { retentionDays: 1 });
    assert.throws(() => parseConfig({ files: { retentionDays: 0 } }, dir));
    assert.throws(() => parseConfig({ files: { days: 1 } }, dir));
  });

  it('records conversation history in a folder next to the config unless told otherwise', () => {
    assert.deepStrictEqual(parseConfig({}, dir).history, { enabled: true, dir: path.join(dir, 'history') });
    assert.deepStrictEqual(parseConfig({ history: { enabled: false, dir: '~/chats' } }, dir).history, {
      enabled: false,
      dir: path.join(homedir(), 'chats'),
    });
    assert.throws(() => parseConfig({ history: { folder: 'x' } }, dir));
  });

  it('keeps long-term memory on, in a folder next to the config, capped per file', () => {
    assert.deepStrictEqual(parseConfig({}, dir).memory, {
      enabled: true,
      dir: path.join(dir, 'memory'),
      maxBytes: 8000,
    });
    assert.deepStrictEqual(parseConfig({ memory: { enabled: false, dir: '~/notes', maxBytes: 100 } }, dir).memory, {
      enabled: false,
      dir: path.join(homedir(), 'notes'),
      maxBytes: 100,
    });
    assert.throws(() => parseConfig({ memory: { maxBytes: 0 } }, dir));
    assert.throws(() => parseConfig({ memory: { folder: 'x' } }, dir));
  });
});

describe('defaultConfigFile', () => {
  it('lives in the user config folder so personal paths stay out of the repo', () => {
    const previous = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = '/cfg';
    try {
      assert.strictEqual(defaultConfigFile(), path.join('/cfg', 'slack-agent', 'config.json'));
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
    }
  });
});
