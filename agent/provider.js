const ANYROUTER_URL = 'https://anyrouter.dev/api';

const DIRECT_CREDENTIALS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
const CLOUD_FLAGS = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];

/**
 * @typedef {Record<string, string | undefined>} Env
 */

/**
 * @typedef {Object} ProviderAdapter
 * @property {(env: Env) => string | null} missing - What the user must set before this provider works, or null.
 * @property {(env: Env, baseUrl?: string) => Env} env - The environment the Claude Agent SDK runs with.
 * @property {(model?: string) => string | undefined} model - The configured model in this provider's naming.
 */

/**
 * @param {Env} env
 * @param {string[]} names
 * @returns {Env}
 */
function without(env, names) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)));
}

/** @type {Record<'anthropic' | 'claude-code' | 'anyrouter', ProviderAdapter>} */
const ADAPTERS = {
  anthropic: {
    missing: (env) => (DIRECT_CREDENTIALS.some((name) => env[name]) ? null : 'ANTHROPIC_API_KEY'),
    env: (env, baseUrl) => (baseUrl ? { ...env, ANTHROPIC_BASE_URL: baseUrl } : env),
    model: (model) => model,
  },
  'claude-code': {
    missing: () => null,
    env: (env) => without(env, [...DIRECT_CREDENTIALS, 'ANTHROPIC_BASE_URL']),
    model: (model) => model,
  },
  anyrouter: {
    missing: (env) => (env.ANYROUTER_API_KEY ? null : 'ANYROUTER_API_KEY'),
    env: (env, baseUrl = ANYROUTER_URL) => ({
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'anthropic/claude-opus-latest',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'anthropic/claude-sonnet-latest',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'anthropic/claude-haiku-latest',
      ...without(env, [...DIRECT_CREDENTIALS, ...CLOUD_FLAGS, 'CLAUDE_CODE_OAUTH_TOKEN']),
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_API_KEY: env.ANYROUTER_API_KEY,
    }),
    model: (model = 'sonnet') => (model.startsWith('claude-') ? `anthropic/${model}` : model),
  },
};

/**
 * @param {Env} env
 * @returns {keyof typeof ADAPTERS} The provider whose credentials are set, or the local Claude Code login.
 */
function detectProvider(env) {
  if (!ADAPTERS.anthropic.missing(env)) return 'anthropic';
  if (!ADAPTERS.anyrouter.missing(env)) return 'anyrouter';
  return 'claude-code';
}

/**
 * @typedef {Object} ResolvedProvider
 * @property {keyof typeof ADAPTERS} name
 * @property {Env} env
 * @property {string | undefined} model
 */

/**
 * Turn the provider settings into the environment and model for the Claude Agent SDK.
 * @param {{ type: 'auto' | keyof typeof ADAPTERS, baseUrl?: string }} provider
 * @param {string | undefined} model - `behavior.model` from the config.
 * @param {Env} [env]
 * @returns {ResolvedProvider}
 */
export function resolveProvider(provider, model, env = process.env) {
  const name = provider.type === 'auto' ? detectProvider(env) : provider.type;
  const adapter = ADAPTERS[name];
  const missing = adapter.missing(env);
  if (missing) throw new Error(`The ${name} provider needs ${missing}. Set it in .env.`);
  return { name, env: adapter.env(env, provider.baseUrl), model: adapter.model(model) };
}
