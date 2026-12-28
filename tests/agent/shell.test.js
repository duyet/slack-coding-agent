import assert from 'node:assert';
import { describe, it } from 'node:test';

import { checkCommand, splitCommand } from '../../agent/shell.js';

const policy = {
  allow: ['glab *', 'git *', 'jq *', 'cd *', 'curl *'],
  requireApproval: ['glab mr merge *', '*deploy*'],
};

describe('checkCommand', () => {
  it('runs allowed commands, including pipes and && chains of allowed parts', () => {
    assert.deepStrictEqual(checkCommand(policy, new Set(), 'glab mr list'), { allowed: true });
    assert.deepStrictEqual(checkCommand(policy, new Set(), 'cd repo && glab mr view 12 | jq .title'), {
      allowed: true,
    });
  });

  it('refuses a command when any chained part is outside the allow list', () => {
    const result = checkCommand(policy, new Set(), 'git status; rm -rf /');
    assert.strictEqual(result.allowed, false);
    assert.match(result.allowed ? '' : result.reason, /rm -rf/);
  });

  it('refuses substitution and redirects that would hide a second command', () => {
    for (const command of ['git log $(rm -rf ~)', 'git log `id`', 'curl x > ~/.zshrc', 'git apply < patch']) {
      assert.strictEqual(checkCommand(policy, new Set(), command).allowed, false, command);
    }
  });

  it('holds merges and deploys until the exact command is approved', () => {
    const approved = new Set();
    assert.match(String(Reflect.get(checkCommand(policy, approved, 'glab mr merge 12'), 'reason')), /request_approval/);
    approved.add('glab mr merge 12');
    assert.deepStrictEqual(checkCommand(policy, approved, 'glab mr merge 12'), { allowed: true });
    assert.strictEqual(checkCommand(policy, approved, 'glab mr merge 13').allowed, false);
  });
});

describe('splitCommand', () => {
  it('splits on pipes, &&, || and ;', () => {
    assert.deepStrictEqual(splitCommand('a | b && c || d; e'), ['a', 'b', 'c', 'd', 'e']);
  });
});
