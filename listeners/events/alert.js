import { alertSource, extractAlertText, fenceAlertText, isAlert } from '../../agent/alerts.js';
import { loadConfig } from '../../agent/config.js';
import { currentProfile, runAgent } from '../../agent/index.js';
import { sessionStore } from '../../thread-context/index.js';
import { runInThread } from '../../thread-context/thread-queue.js';

const SEEN_LIMIT = 1000;

/**
 * @typedef {Object} AlertHandlerDeps
 * @property {typeof runAgent} runAgent
 * @property {typeof currentProfile} profile
 * @property {() => { bots: string[], channels: string[], ownerPowers: boolean }} alerts
 * @property {import('../../thread-context/thread-queue.js').ThreadSessions} sessions
 * @property {Set<string>} seen - Channel and ts of alerts already taken, so one alert runs once.
 */

/** @type {AlertHandlerDeps} */
const defaultDeps = {
  runAgent,
  profile: currentProfile,
  alerts: () => loadConfig().alerts,
  sessions: sessionStore,
  seen: new Set(),
};

/**
 * @param {Set<string>} seen
 * @param {string} key
 * @returns {boolean} False when the key was already taken.
 */
function claim(seen, key) {
  if (seen.has(key)) return false;
  seen.add(key);
  if (seen.size > SEEN_LIMIT) seen.delete(/** @type {string} */ (seen.values().next().value));
  return true;
}

/**
 * Run the agent on a message from a listed alert bot and answer in its thread.
 * @param {{
 *   client: import('@slack/web-api').WebClient,
 *   context: { botId?: string, botUserId?: string },
 *   event: import('../../agent/alerts.js').AlertMessage,
 *   logger: import('@slack/bolt').Logger,
 *   setStatus?: (status: { status: string, loading_messages?: string[] }) => Promise<unknown>,
 * }} args
 * @param {AlertHandlerDeps} [deps]
 * @returns {Promise<void>}
 */
export async function handleAlert({ client, context, event, logger, setStatus }, deps = defaultDeps) {
  const alerts = deps.alerts();
  if (!isAlert(event, alerts, { botId: context.botId, botUserId: context.botUserId })) return;
  if (!claim(deps.seen, `${event.channel}:${event.ts}`)) return;

  const profile = deps.profile();
  const channelId = event.channel;
  const threadTs = event.thread_ts || event.ts;
  try {
    if (setStatus) {
      const { status, messages } = profile.thinking();
      await setStatus({ status, loading_messages: messages }).catch((e) => logger.warn(`Alert status failed: ${e}`));
    }
    const prompt = profile.render('prompts/alert.md', {
      source: alertSource(event),
      channel: channelId,
      text: fenceAlertText(extractAlertText(event)),
    });
    const agentDeps = {
      client,
      userId: '',
      channelId,
      threadTs,
      messageTs: event.ts,
      source: /** @type {const} */ ('alert'),
      trusted: alerts.ownerPowers,
    };
    const { responseText } = await runInThread(deps.sessions, deps.runAgent, prompt, agentDeps, deps.profile);
    await client.chat.postMessage({ channel: channelId, thread_ts: threadTs, markdown_text: responseText });
  } catch (e) {
    logger.error(`Failed to handle alert: ${e}`);
    await client.chat.postMessage({ channel: channelId, thread_ts: threadTs, text: profile.error(e) });
  }
}
