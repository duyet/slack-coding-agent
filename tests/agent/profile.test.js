import assert from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { createProfile, DEFAULT_PROFILE_DIR, findSkill, pluginSkills } from '../../agent/profile.js';

describe('createProfile', () => {
  let base;
  let defaults;
  let user;

  /** @param {string} dir @param {string} file @param {string} body */
  const write = (dir, file, body) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), body);
  };

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'profile-test-'));
    defaults = path.join(base, 'defaults');
    user = path.join(base, 'user');
    write(defaults, 'prompts/system.md', 'default prompt\n');
    write(defaults, 'slack/error.md', 'Oops ({error}) again {error}');
    write(defaults, 'slack/thinking.md', '# Working\n\n- one\n- two\n');
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('lets a user file replace the default with the same name', () => {
    write(user, 'prompts/system.md', 'my prompt');
    assert.strictEqual(createProfile([defaults, user]).text('prompts/system.md'), 'my prompt');
  });

  it('falls back to the default when the user folder lacks the file or does not exist', () => {
    assert.strictEqual(createProfile([defaults, user]).text('prompts/system.md'), 'default prompt');
    assert.deepStrictEqual(createProfile([defaults, user]).dirs, [defaults]);
  });

  it('reads the Slack status from the heading and loading messages from the list', () => {
    assert.deepStrictEqual(createProfile([defaults]).thinking(), { status: 'Working', messages: ['one', 'two'] });
  });

  it('fills every {error} placeholder in the error message', () => {
    assert.strictEqual(createProfile([defaults]).error('boom'), 'Oops (boom) again boom');
  });

  it('fails loudly on a missing file but reports optional ones with has()', () => {
    const profile = createProfile([defaults]);
    assert.throws(() => profile.text('prompts/missing.md'), /Profile file not found/);
    assert.strictEqual(profile.has('prompts/instructions.md'), false);
  });

  it('enables only skills from profile folders, named by plugin', () => {
    write(defaults, '.claude-plugin/plugin.json', '{"name":"base"}');
    write(defaults, 'skills/review/SKILL.md', '---\nname: review\n---\n');
    write(user, 'skills/deploy/SKILL.md', '---\nname: deploy\n---\n');
    mkdirSync(path.join(user, 'skills', 'empty'));
    assert.deepStrictEqual(createProfile([defaults, user]).skills(), ['base:review', 'user:deploy']);
  });

  it('leaves placeholders inside substituted values as written', () => {
    write(defaults, 'prompts/alert.md', '<alert>{text}</alert> from {source}');
    const profile = createProfile([defaults]);
    assert.strictEqual(
      profile.render('prompts/alert.md', { text: 'see {source}', source: 'bot' }),
      '<alert>see {source}</alert> from bot',
    );
  });

  it('names skills of an extra plugin folder by its plugin name and skips missing folders', () => {
    const plugin = path.join(base, 'team-plugin');
    write(plugin, '.claude-plugin/plugin.json', '{"name":"team"}');
    write(plugin, 'skills/why/SKILL.md', '---\nname: why\n---\n');
    write(plugin, 'skills/notes/README.md', 'not a skill');
    write(plugin, 'agents/helper.md', '---\nname: helper\n---\n');
    assert.deepStrictEqual(pluginSkills([plugin, path.join(base, 'missing')]), ['team:why']);
  });

  it('finds a skill by plugin name, drops its front matter and reports its folder', () => {
    const plugin = path.join(base, 'team-plugin');
    write(plugin, '.claude-plugin/plugin.json', '{"name":"team"}');
    write(
      plugin,
      'skills/why/SKILL.md',
      '---\nname: why\ndisable-model-invocation: true\n---\n\n# Why\n\nAsk why five times.\n',
    );
    const folder = path.join(plugin, 'skills', 'why');
    assert.deepStrictEqual(findSkill([plugin], 'team:why'), {
      name: 'team:why',
      dir: folder,
      body: '# Why\n\nAsk why five times.',
    });
  });

  it('names a skill of a plugin without a manifest by its folder', () => {
    const plugin = path.join(base, 'notes');
    write(plugin, 'skills/recap/SKILL.md', 'Plain body, no front matter.\n');
    assert.strictEqual(findSkill([plugin], 'notes:recap')?.body, 'Plain body, no front matter.');
  });

  it('keeps a horizontal rule in the body when the front matter is empty', () => {
    const plugin = path.join(base, 'rules');
    write(plugin, 'skills/a/SKILL.md', '---\n---\nBefore\n\n---\n\nAfter\n');
    assert.strictEqual(findSkill([plugin], 'rules:a')?.body, 'Before\n\n---\n\nAfter');
  });

  it('returns null for a skill that is not there or is named without its plugin', () => {
    const plugin = path.join(base, 'team-plugin');
    write(plugin, 'skills/why/SKILL.md', 'body');
    assert.strictEqual(findSkill([plugin], 'team:missing'), null);
    assert.strictEqual(findSkill([plugin], 'why'), null);
    assert.strictEqual(findSkill([plugin], 'team:../why'), null);
    assert.strictEqual(findSkill([path.join(base, 'missing')], 'team:why'), null);
  });

  it('prefers the later folder when two plugins share a skill name', () => {
    const first = path.join(base, 'one', 'team');
    const second = path.join(base, 'two', 'team');
    write(first, 'skills/why/SKILL.md', 'first');
    write(second, 'skills/why/SKILL.md', 'second');
    assert.strictEqual(findSkill([first, second], 'team:why')?.body, 'second');
  });

  it('ships every file the code reads in the default profile', () => {
    const profile = createProfile([DEFAULT_PROFILE_DIR]);
    for (const file of [
      'prompts/system.md',
      'prompts/coding-agents.md',
      'prompts/coding-agents-prompt.md',
      'prompts/alert.md',
      'slack/greeting.md',
      'slack/error.md',
      'slack/thinking.md',
      'tools/add_emoji_reaction.md',
      'tools/list_workspaces.md',
      'tools/add_workspace.md',
      'tools/coding_agent_list.md',
      'tools/coding_agent_read.md',
      'tools/coding_agent_prompt.md',
      'tools/coding_agent_spawn.md',
      'tools/coding_agent_remove_worktree.md',
      'tools/request_approval.md',
      'tools/post_message.md',
      'tools/post_blocks.md',
      'tools/render_chart.md',
      'tools/upload_file.md',
      'prompts/identity.md',
      'prompts/reply-judgment.md',
      'prompts/conversation.md',
      'prompts/conversation-requester.md',
      'prompts/conversation-link.md',
      'prompts/conversation-channel.md',
      'prompts/conversation-latest.md',
      'prompts/conversation-tagged.md',
      'prompts/channel-kind/public.md',
      'prompts/channel-kind/private.md',
      'prompts/channel-kind/dm.md',
      'prompts/channel-kind/group-dm.md',
      'prompts/source/mention.md',
      'prompts/source/dm.md',
      'prompts/source/thread.md',
      'prompts/source/command.md',
      'prompts/source/schedule.md',
      'prompts/source/alert.md',
      'prompts/source/followup.md',
      'prompts/slack-format.md',
      'slack/progress.md',
      'slack/followup-chosen.md',
      'slack/followup-unknown.md',
      'prompts/default-skill.md',
      'prompts/command.md',
      'slack/command-start.md',
      'prompts/thread-history.md',
      'tools/read_thread.md',
      'slack/no-thread.md',
      'slack/read-thread-denied.md',
      'prompts/thread-history-omitted.md',
      'prompts/attachments.md',
      'prompts/memory.md',
      'prompts/memory-team.md',
      'prompts/memory-me.md',
      'tools/remember.md',
      'tools/forget.md',
      'memory/remember-saved.md',
      'memory/remember-duplicate.md',
      'memory/remember-empty.md',
      'memory/remember-too-long.md',
      'memory/remember-full.md',
      'memory/remember-no-user.md',
      'memory/forget-forgot.md',
      'memory/forget-not-found.md',
      'memory/forget-empty.md',
      'memory/forget-no-user.md',
      'memory/team-denied.md',
    ]) {
      assert.ok(profile.text(file).length > 0, `${file} has text`);
    }
  });
});
