import { loadConfig } from '../../agent/config.js';
import { handleSlashCommand } from './slash-command.js';

/**
 * Register a slash command listener for each configured command.
 * @param {import('@slack/bolt').App} app
 * @returns {void}
 */
export function register(app) {
  for (const name of Object.keys(loadConfig().commands)) {
    app.command(`/${name}`, handleSlashCommand);
  }
}
