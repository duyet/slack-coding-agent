import { findSkill } from './profile.js';

/**
 * @typedef {Object} SkillCommand
 * @property {string} name - The command name without its `/` or `!`.
 * @property {string} skill - The skill the command runs.
 * @property {string} args - The rest of the text after the command.
 */

/**
 * Find a configured command at the start of a message, written `/name` or `!name`.
 * @param {string} text
 * @param {Record<string, string>} commands - Command name to skill name.
 * @returns {SkillCommand | null}
 */
export function parseCommand(text, commands) {
  const match = text.trim().match(/^[/!]([a-z0-9][a-z0-9_-]*)(?:\s+([\s\S]*))?$/);
  if (!match || !Object.hasOwn(commands, match[1])) return null;
  return { name: match[1], skill: commands[match[1]], args: (match[2] ?? '').trim() };
}

/**
 * The prompt the model gets: a configured command becomes the skill's own instructions with the arguments filled in, any other text passes through.
 * @param {string} text
 * @param {Record<string, string>} commands
 * @param {import('./profile.js').Profile} profile
 * @param {string[]} skillDirs - Plugin folders the skills are read from.
 * @returns {string}
 */
export function commandPrompt(text, commands, profile, skillDirs) {
  const command = parseCommand(text, commands);
  if (!command) return text;
  const skill = findSkill(skillDirs, command.skill);
  if (!skill) {
    console.warn(`Skill not found for command ${command.name}: ${command.skill}`);
    return text;
  }
  return profile.render('prompts/command.md', {
    skill: skill.name,
    dir: skill.dir,
    body: skill.body.replaceAll('$ARGUMENTS', () => command.args),
    args: command.args,
  });
}

/**
 * System prompt text that applies the default skill to every run, or an empty string when none is set or it is missing.
 * @param {string | undefined} name
 * @param {import('./profile.js').Profile} profile
 * @param {string[]} skillDirs - Plugin folders the skills are read from.
 * @returns {string}
 */
export function defaultSkillPrompt(name, profile, skillDirs) {
  if (!name) return '';
  const skill = findSkill(skillDirs, name);
  if (!skill) {
    console.warn(`Default skill not found: ${name}`);
    return '';
  }
  return profile.render('prompts/default-skill.md', { skill: skill.name, dir: skill.dir, body: skill.body });
}
