import { sessionStore } from '../thread-context/index.js';
import { runInThread } from '../thread-context/thread-queue.js';
import { runAgent } from './agent.js';
import { loadConfig } from './config.js';
import { createProfile, DEFAULT_PROFILE_DIR } from './profile.js';
import { resolveProvider } from './provider.js';
import { startScheduler } from './schedules.js';

export { runAgent };

/**
 * @returns {import('./profile.js').Profile}
 */
export function currentProfile() {
  return createProfile([DEFAULT_PROFILE_DIR, loadConfig().profileDir]);
}

/**
 * Check the model provider before the app starts, so a missing key stops it with a clear message.
 * @returns {string} The provider's name.
 */
export function startupProvider() {
  const { provider, behavior } = loadConfig();
  return resolveProvider(provider, behavior.model).name;
}

/**
 * Post each due schedule as a new thread and answer it there. Replies in that thread continue the session.
 * @param {import('@slack/web-api').WebClient} client
 * @param {import('@slack/bolt').Logger} logger
 * @returns {() => void}
 */
export function startSchedules(client, logger) {
  return startScheduler({
    dirs: () => currentProfile().dirs,
    onError: (message) => logger.error(message),
    run: async (schedule) => {
      const profile = currentProfile();
      const posted = await client.chat.postMessage({
        channel: schedule.channel,
        text: profile.render('slack/schedule-start.md', { name: schedule.name }),
      });
      const threadTs = /** @type {string} */ (posted.ts);
      try {
        const deps = {
          client,
          userId: '',
          channelId: schedule.channel,
          threadTs,
          messageTs: threadTs,
          source: /** @type {const} */ ('schedule'),
          trusted: true,
        };
        const { responseText } = await runInThread(sessionStore, runAgent, schedule.prompt, deps, currentProfile);
        await client.chat.postMessage({ channel: schedule.channel, thread_ts: threadTs, markdown_text: responseText });
      } catch (e) {
        await client.chat.postMessage({ channel: schedule.channel, thread_ts: threadTs, text: profile.error(e) });
        throw e;
      }
    },
  });
}
