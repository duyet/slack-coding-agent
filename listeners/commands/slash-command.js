import { currentProfile, runAgent } from '../../agent/index.js';
import { sessionStore } from '../../thread-context/index.js';
import { runInThread } from '../../thread-context/thread-queue.js';
import { buildReplyMessage } from '../views/feedback-builder.js';

/**
 * @typedef {Object} SlashCommandHandlerDeps
 * @property {typeof runAgent} runAgent
 * @property {typeof currentProfile} profile
 * @property {import('../../thread-context/thread-queue.js').ThreadSessions} sessions
 */

/** @type {SlashCommandHandlerDeps} */
const defaultDeps = { runAgent, profile: currentProfile, sessions: sessionStore };

/**
 * Post a slash command as a new thread and run its skill there as the user who typed it. Replies in that thread continue the session.
 * @param {import('@slack/bolt').AllMiddlewareArgs & import('@slack/bolt').SlackCommandMiddlewareArgs} args
 * @param {SlashCommandHandlerDeps} [deps]
 * @returns {Promise<void>}
 */
export async function handleSlashCommand({ ack, client, command, context, logger, respond }, deps = defaultDeps) {
  await ack();
  const profile = deps.profile();
  const name = command.command.replace(/^\//, '');
  const channelId = command.channel_id;
  const userId = command.user_id;
  const args = command.text.trim();

  let threadTs;
  try {
    const posted = await client.chat.postMessage({
      channel: channelId,
      text: profile.render('slack/command-start.md', { user: userId, command: name, text: args }),
    });
    threadTs = /** @type {string} */ (posted.ts);
  } catch (e) {
    logger.error(`Failed to start /${name}: ${e}`);
    await respond({ response_type: 'ephemeral', text: profile.error(e) });
    return;
  }

  try {
    const agentDeps = {
      client,
      userId,
      channelId,
      threadTs,
      messageTs: threadTs,
      source: /** @type {const} */ ('command'),
      userToken: context.userToken,
    };
    const { responseText } = await runInThread(
      deps.sessions,
      deps.runAgent,
      `/${name} ${args}`.trim(),
      agentDeps,
      deps.profile,
    );
    await client.chat.postMessage({
      channel: channelId,
      thread_ts: threadTs,
      ...buildReplyMessage(responseText),
    });
  } catch (e) {
    logger.error(`Failed to run /${name}: ${e}`);
    await client.chat.postMessage({ channel: channelId, thread_ts: threadTs, text: profile.error(e) });
  }
}
