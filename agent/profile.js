import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PROFILE_DIR = fileURLToPath(new URL('../profile', import.meta.url));

/**
 * @typedef {Object} Profile
 * @property {string[]} dirs - Profile folders, later ones override earlier ones.
 * @property {(file: string) => string} text - Markdown text of a profile file.
 * @property {(file: string) => boolean} has - Whether any profile folder has the file.
 * @property {() => string[]} skills - Plugin-qualified names of the skills in the profile folders.
 * @property {() => { status: string, messages: string[] }} thinking - Slack status shown while the agent works.
 * @property {(file: string, vars: Record<string, string>) => string} render - Profile text with each `{name}` replaced.
 * @property {(error: unknown) => string} error - Slack message shown when a turn fails.
 * @property {(toolName: string) => string} progress - Slack status for a tool call, from the longest matching name or prefix.
 */

/**
 * @typedef {Object} SkillFolder
 * @property {string} name - `<plugin name>:<skill folder>`, the name the Agent SDK gives a local plugin skill.
 * @property {string} dir - Absolute path of the skill folder.
 */

/**
 * @param {string[]} dirs - Plugin folders. The plugin name comes from `.claude-plugin/plugin.json`, else the folder name.
 * @returns {SkillFolder[]}
 */
function skillFolders(dirs) {
  return dirs.flatMap((dir) => {
    const skillsDir = path.join(dir, 'skills');
    if (!existsSync(skillsDir)) return [];
    const manifest = path.join(dir, '.claude-plugin', 'plugin.json');
    const plugin = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).name : path.basename(dir);
    return readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(path.join(skillsDir, entry.name, 'SKILL.md')))
      .map((entry) => ({ name: `${plugin}:${entry.name}`, dir: path.resolve(skillsDir, entry.name) }));
  });
}

/**
 * Skill names as the Agent SDK exposes them for local plugins: `<plugin name>:<skill folder>`.
 * @param {string[]} dirs - Plugin folders.
 * @returns {string[]}
 */
export function pluginSkills(dirs) {
  return skillFolders(dirs).map(({ name }) => name);
}

/**
 * @typedef {Object} Skill
 * @property {string} name
 * @property {string} dir - Absolute path of the skill folder, where its relative links resolve from.
 * @property {string} body - The SKILL.md text without its front matter.
 */

/**
 * Read a skill so its instructions can be put in a prompt, whatever its `disable-model-invocation` setting.
 * @param {string[]} dirs - Plugin folders. A later folder wins over an earlier one with the same skill name.
 * @param {string} name - `<plugin name>:<skill folder>`.
 * @returns {Skill | null}
 */
export function findSkill(dirs, name) {
  const folder = skillFolders(dirs).findLast((candidate) => candidate.name === name);
  if (!folder) return null;
  const source = readFileSync(path.join(folder.dir, 'SKILL.md'), 'utf8');
  const body = source.replace(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/, '').trim();
  return { name, dir: folder.dir, body };
}

/**
 * @param {string[]} dirs - Profile folders in priority order, lowest first. Missing folders are skipped.
 * @returns {Profile}
 */
export function createProfile(dirs) {
  const existing = dirs.filter((dir) => existsSync(dir));

  /** @param {string} file */
  function text(file) {
    const dir = existing.findLast((candidate) => existsSync(path.join(candidate, file)));
    if (!dir) throw new Error(`Profile file not found: ${file}`);
    return readFileSync(path.join(dir, file), 'utf8').trim();
  }

  /** @param {string} file */
  function has(file) {
    return existing.some((dir) => existsSync(path.join(dir, file)));
  }

  function skills() {
    return pluginSkills(existing);
  }

  function thinking() {
    const lines = text('slack/thinking.md').split('\n');
    const status =
      lines
        .find((line) => line.startsWith('# '))
        ?.slice(2)
        .trim() ?? '';
    const messages = lines.filter((line) => line.startsWith('- ')).map((line) => line.slice(2).trim());
    return { status, messages };
  }

  /**
   * @param {string} file
   * @param {Record<string, string>} vars
   */
  function render(file, vars) {
    return text(file).replace(/\{(\w+)\}/g, (match, name) => (name in vars ? vars[name] : match));
  }

  /** @param {unknown} error */
  function error(error) {
    return render('slack/error.md', { error: String(error) });
  }

  /** @param {string} toolName */
  function progress(toolName) {
    const labels = text('slack/progress.md')
      .split('\n')
      .map((line) => line.match(/^([^\s#:]+):\s*(.+)$/))
      .filter((match) => match !== null)
      .map(([, name, label]) => ({ name, label: label.trim() }));
    const match = labels
      .filter(({ name }) => name !== 'default' && toolName.startsWith(name))
      .sort((a, b) => b.name.length - a.name.length)[0];
    const label = match?.label ?? labels.find(({ name }) => name === 'default')?.label ?? '';
    const server = toolName.match(/^mcp__(.+?)__/)?.[1] ?? '';
    return label.replace('{server}', server);
  }

  return { dirs: existing, text, has, skills, thinking, render, error, progress };
}
