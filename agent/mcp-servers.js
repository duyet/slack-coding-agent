import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * MCP servers declared in each plugin folder's `.mcp.json`, by server name.
 * @param {string[]} dirs - Plugin folders.
 * @returns {Record<string, Record<string, unknown>>}
 */
export function pluginMcpServers(dirs) {
  /** @type {Record<string, Record<string, unknown>>} */
  const servers = {};
  for (const dir of dirs) {
    const file = path.join(dir, '.mcp.json');
    if (!existsSync(file)) continue;
    const parsed = JSON.parse(readFileSync(file, 'utf8').replaceAll(/\$\{CLAUDE_PLUGIN_ROOT\}/g, () => dir));
    Object.assign(servers, parsed.mcpServers ?? parsed);
  }
  return servers;
}

/**
 * The servers a run may use: all of them for owners, only the allow-listed ones otherwise.
 * @param {Record<string, Record<string, unknown>>} servers
 * @param {string[] | 'all'} allowed
 * @param {(message: string) => void} [warn]
 * @returns {Record<string, Record<string, unknown>>}
 */
export function allowedMcpServers(servers, allowed, warn = console.warn) {
  if (allowed === 'all') return servers;
  /** @type {Record<string, Record<string, unknown>>} */
  const picked = {};
  for (const name of allowed) {
    if (Object.hasOwn(servers, name)) picked[name] = servers[name];
    else warn(`team.mcpServers names an unknown MCP server: ${name}`);
  }
  return picked;
}
