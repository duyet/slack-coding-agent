import assert from 'node:assert';
import { describe, it } from 'node:test';

import { resolveProvider } from '../../agent/provider.js';

const auto = /** @type {const} */ ({ type: 'auto' });

describe('resolveProvider', () => {
  it('uses the local Claude Code login when no key is set', () => {
    const { name, env, model } = resolveProvider(auto, undefined, { HOME: '/home/me' });
    assert.strictEqual(name, 'claude-code');
    assert.deepStrictEqual(env, { HOME: '/home/me' });
    assert.strictEqual(model, undefined);
  });

  it('picks the provider whose key is set, Anthropic before AnyRouter', () => {
    assert.strictEqual(resolveProvider(auto, undefined, { ANYROUTER_API_KEY: 'ar' }).name, 'anyrouter');
    const both = { ANYROUTER_API_KEY: 'ar', ANTHROPIC_API_KEY: 'an' };
    assert.strictEqual(resolveProvider(auto, undefined, both).name, 'anthropic');
  });

  it('ignores a key that is present but empty', () => {
    assert.strictEqual(resolveProvider(auto, undefined, { ANTHROPIC_API_KEY: '' }).name, 'claude-code');
  });

  it('never sends another credential to AnyRouter', () => {
    const { env } = resolveProvider({ type: 'anyrouter' }, 'sonnet', {
      ANYROUTER_API_KEY: 'ar',
      ANTHROPIC_API_KEY: 'an',
      ANTHROPIC_AUTH_TOKEN: 'token',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth',
      CLAUDE_CODE_USE_BEDROCK: '1',
    });
    assert.strictEqual(env.ANTHROPIC_BASE_URL, 'https://anyrouter.dev/api');
    assert.strictEqual(env.ANTHROPIC_API_KEY, 'ar');
    for (const name of ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK']) {
      assert.ok(!(name in env), `${name} is removed`);
    }
  });

  it('names models the way AnyRouter does and keeps aliases on the latest version', () => {
    const env = { ANYROUTER_API_KEY: 'ar' };
    assert.strictEqual(resolveProvider(auto, undefined, env).model, 'sonnet');
    assert.strictEqual(resolveProvider(auto, 'claude-opus-5-6', env).model, 'anthropic/claude-opus-5-6');
    assert.strictEqual(resolveProvider(auto, 'anyrouter/free', env).model, 'anyrouter/free');
    const resolved = resolveProvider(auto, 'sonnet', env).env;
    assert.strictEqual(resolved.ANTHROPIC_DEFAULT_SONNET_MODEL, 'anthropic/claude-sonnet-latest');
  });

  it('keeps an API key away from the Claude Code login when that login is chosen', () => {
    const { env } = resolveProvider({ type: 'claude-code' }, undefined, { ANTHROPIC_API_KEY: 'an' });
    assert.ok(!('ANTHROPIC_API_KEY' in env));
  });

  it('says which variable is missing for a chosen provider', () => {
    assert.throws(() => resolveProvider({ type: 'anyrouter' }, undefined, {}), /ANYROUTER_API_KEY/);
    assert.throws(() => resolveProvider({ type: 'anthropic' }, undefined, {}), /ANTHROPIC_API_KEY/);
  });
});
