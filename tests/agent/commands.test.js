import assert from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { commandPrompt, defaultSkillPrompt, parseCommand } from '../../agent/commands.js';
import { createProfile, DEFAULT_PROFILE_DIR } from '../../agent/profile.js';

const commands = { why: 'team:why', bro: 'team:bro', json: 'team:json' };
const profile = createProfile([DEFAULT_PROFILE_DIR]);

const plugin = mkdtempSync(path.join(tmpdir(), 'commands-test-'));
after(() => rmSync(plugin, { recursive: true, force: true }));

/** @param {string} name @param {string} body */
const writeSkill = (name, body) => {
  mkdirSync(path.join(plugin, 'skills', name), { recursive: true });
  writeFileSync(path.join(plugin, 'skills', name, 'SKILL.md'), body);
};
mkdirSync(path.join(plugin, '.claude-plugin'));
writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), '{"name":"team"}');
writeSkill('why', '---\nname: why\n---\nAsk why about: $ARGUMENTS. Then read [the guide](guide.md).\n');
writeSkill('bro', '---\nname: bro\ndisable-model-invocation: true\n---\nBe brief.\n');
writeSkill('json', '---\nname: json\n---\nReply as {"ok": true} and keep {skill} literal.\n');

describe('parseCommand', () => {
  it('reads a slash or bang command and the rest as arguments', () => {
    assert.deepStrictEqual(parseCommand('/why is the build red', commands), {
      name: 'why',
      skill: 'team:why',
      args: 'is the build red',
    });
    assert.deepStrictEqual(parseCommand('  !why is the build red\nsince Monday', commands), {
      name: 'why',
      skill: 'team:why',
      args: 'is the build red\nsince Monday',
    });
  });

  it('accepts a command with no arguments, so !bro works mid-thread', () => {
    assert.deepStrictEqual(parseCommand('!bro', commands), { name: 'bro', skill: 'team:bro', args: '' });
  });

  it('passes unknown commands and plain text through', () => {
    assert.strictEqual(parseCommand('/deploy now', commands), null);
    assert.strictEqual(parseCommand('why is the build red', commands), null);
    assert.strictEqual(parseCommand('!whyever', commands), null);
    assert.strictEqual(parseCommand('!constructor', commands), null);
  });
});

describe('commandPrompt', () => {
  it('inlines the skill with the arguments and its folder', () => {
    const prompt = commandPrompt('!why is the build red', commands, profile, [plugin]);
    assert.match(
      prompt,
      /<skill name="team:why">\nAsk why about: is the build red\. Then read \[the guide\]\(guide\.md\)\.\n<\/skill>/,
    );
    assert.ok(prompt.includes(`\`${path.join(plugin, 'skills', 'why')}\``));
    assert.match(prompt, /Arguments: is the build red$/);
    assert.doesNotMatch(prompt, /disable-model-invocation|Skill tool/);
  });

  it('inlines a skill the Skill tool would refuse', () => {
    const prompt = commandPrompt('!bro', commands, profile, [plugin]);
    assert.match(prompt, /Be brief\./);
    assert.doesNotMatch(prompt, /name: bro/);
  });

  it('fills $ARGUMENTS with the arguments as written, including $ patterns', () => {
    const prompt = commandPrompt('!why costs $& and $1', commands, profile, [plugin]);
    assert.match(prompt, /Ask why about: costs \$& and \$1\./);
  });

  it('leaves braces in the skill body and the arguments untouched', () => {
    const prompt = commandPrompt('!json {skill} {args}', commands, profile, [plugin]);
    assert.match(prompt, /Reply as \{"ok": true\} and keep \{skill\} literal\./);
    assert.match(prompt, /Arguments: \{skill\} \{args\}$/);
  });

  it('passes the text through with a warning when the skill is missing', (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    assert.strictEqual(commandPrompt('!why is the build red', commands, profile, []), '!why is the build red');
    assert.strictEqual(warn.mock.callCount(), 1);
  });

  it('leaves other text unchanged', () => {
    assert.strictEqual(commandPrompt('hello there', commands, profile, [plugin]), 'hello there');
  });
});

describe('defaultSkillPrompt', () => {
  it('inlines the default skill with its folder', () => {
    const prompt = defaultSkillPrompt('team:bro', profile, [plugin]);
    assert.match(prompt, /<skill name="team:bro">\nBe brief\.\n<\/skill>/);
    assert.ok(prompt.includes(`\`${path.join(plugin, 'skills', 'bro')}\``));
    assert.match(prompt, /every request/);
  });

  it('adds nothing when no default skill is set', () => {
    assert.strictEqual(defaultSkillPrompt(undefined, profile, [plugin]), '');
  });

  it('adds nothing with a warning when the default skill is missing', (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    assert.strictEqual(defaultSkillPrompt('team:gone', profile, [plugin]), '');
    assert.strictEqual(warn.mock.callCount(), 1);
  });
});
