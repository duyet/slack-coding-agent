import assert from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { agentPowers } from '../../agent/agent.js';
import { parseConfig } from '../../agent/config.js';
import { allowedMcpServers, pluginMcpServers } from '../../agent/mcp-servers.js';

describe('team MCP servers', () => {
  let dir;
  let pluginDir;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'mcp-servers-test-'));
    pluginDir = path.join(dir, 'plugin');
    mkdirSync(pluginDir);
    writeFileSync(
      path.join(pluginDir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          docs: { command: ['$', '{CLAUDE_PLUGIN_ROOT}/docs-server'].join('') },
          db: { type: 'http', url: 'https://db.example/mcp' },
        },
      }),
    );
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const serversFor = (raw, userId, warn = () => {}) => {
    const config = parseConfig({ owners: ['U_OWNER'], ...raw }, dir);
    const powers = agentPowers(config, { userId });
    return allowedMcpServers(pluginMcpServers([pluginDir]), powers.mcpServers, warn);
  };

  it('gives non-owners no profile MCP servers by default, so a team member cannot reach a database', () => {
    assert.deepStrictEqual(serversFor({}, 'U_TEAM'), {});
  });

  it('gives non-owners only the allow-listed servers', () => {
    assert.deepStrictEqual(Object.keys(serversFor({ team: { mcpServers: ['docs'] } }, 'U_TEAM')), ['docs']);
  });

  it('gives owners every server whatever the allow-list says', () => {
    assert.strictEqual(agentPowers(parseConfig({ owners: ['U_OWNER'] }, dir), { userId: 'U_OWNER' }).mcpServers, 'all');
    assert.deepStrictEqual(Object.keys(serversFor({ team: { mcpServers: ['docs'] } }, 'U_OWNER')).sort(), [
      'db',
      'docs',
    ]);
  });

  it('warns about an allow-listed name that matches no server, so a typo does not fail silently', () => {
    const warnings = [];
    const servers = serversFor({ team: { mcpServers: ['doc*', 'missing'] } }, 'U_TEAM', (m) => warnings.push(m));
    assert.deepStrictEqual(servers, {});
    assert.strictEqual(warnings.length, 2);
    assert.match(warnings[1], /missing/);
  });

  it('resolves the plugin root in server commands like plugin discovery does', () => {
    assert.strictEqual(pluginMcpServers([pluginDir]).docs.command, `${pluginDir}/docs-server`);
  });

  it('rejects unknown keys under team', () => {
    assert.throws(() => parseConfig({ team: { tools: [] } }, dir));
  });
});
