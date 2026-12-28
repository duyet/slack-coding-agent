import path from 'node:path';

import { isNoReply } from '../../agent/conversation.js';
import { currentProfile, runAgent } from '../../agent/index.js';
import { createProgressReporter } from '../../agent/progress.js';
import { attachmentsRoot, withAttachments } from '../../agent/slack-files.js';
import { sessionStore } from '../../thread-context/index.js';
import { runInThread } from '../../thread-context/thread-queue.js';
import { buildFeedbackBlocks } from '../views/feedback-builder.js';
import { handleAlert } from './alert.js';

/**
 * @typedef {Object} UserMessageHandlerDeps
 * @property {typeof runAgent} runAgent
 * @property {typeof currentProfile} profile
 * @property {import('../../thread-context/thread-queue.js').ThreadSessions} sessions
 * @property {typeof fetch} fetch
 * @property {() => string} filesDir - Folder where attached files are saved.
 */

/** @type {UserMessageHandlerDeps} */
export const defaultUserMessageDeps = {
  runAgent,
  profile: currentProfile,
  sessions: sessionStore,
  fetch: globalThis.fetch,
  filesDir: attachmentsRoot,
};

/**
 * @param {import('@slack/types').MessageEvent} event
 * @returns {event is import('@slack/types').GenericMessageEvent | import('@slack/types').FileShareMessageEvent}
 */
function isUserMessageEvent(event) {
  return event.subtype === undefined || event.subtype === 'file_share';
}

/**
 * Slack also sends app_mention for these, and that handler answers them.
 * @param {string | undefined} text
 * @param {string | undefined} botUserId
 * @returns {boolean}
 */
function mentionsBot(text, botUserId) {
  return !!botUserId && !!text?.includes(`<@${botUserId}`);
}

/**
 * Handle messages sent to the agent via DM or in threads the bot is part of.
 * @param {import('@slack/bolt').AllMiddlewareArgs & import('@slack/bolt').SlackEventMiddlewareArgs<'message'>} args
 * @param {UserMessageHandlerDeps} [deps]
 * @returns {Promise<void>}
 */
export async function handleMessage(
  { client, context, event, logger, say, sayStream, setStatus },
  deps = defaultUserMessageDeps,
) {
  if ('bot_id' in event && event.bot_id && (!event.subtype || event.subtype === 'bot_message')) {
    await handleAlert({ client, context, event: /** @type {any} */ (event), logger });
    return;
  }

  // Skip message subtypes (edits, deletes, etc.)
  if (!isUserMessageEvent(event)) return;

  // Skip bot messages
  if ('bot_id' in event && event.bot_id) return;

  const isDm = event.channel_type === 'im';
  const isThreadReply = !!event.thread_ts;

  if (isDm) {
    // DMs are always handled
  } else if (mentionsBot(event.text, context.botUserId)) {
    return;
  } else if (isThreadReply) {
    // Channel thread replies are handled only if the bot is already engaged
    const session = deps.sessions.getSession(event.channel, /** @type {string} */ (event.thread_ts));
    if (session === null) return;
  } else {
    // Top-level channel messages are handled by app_mentioned
    return;
  }

  try {
    const channelId = event.channel;
    const threadTs = event.thread_ts || event.ts;
    const userId = /** @type {string} */ (context.userId);
    const profile = deps.profile();

    // Set assistant thread status with loading messages
    const { status, messages } = profile.thinking();
    await setStatus({ status, loading_messages: messages });
    const text = await withAttachments({
      text: event.text || '',
      files: event.files,
      token: /** @type {string} */ (context.botToken),
      dir: path.join(deps.filesDir(), `${channelId}-${event.ts}`),
      profile,
      fetch: deps.fetch,
    });

    // Run the agent with deps for tool access
    const agentDeps = {
      client,
      userId,
      channelId,
      threadTs,
      messageTs: event.ts,
      messageText: event.text,
      source: isDm ? /** @type {const} */ ('dm') : /** @type {const} */ ('thread'),
      fileNames: event.files?.map((file) => file.name ?? ''),
      userToken: context.userToken,
      botUserId: context.botUserId,
      onProgress: createProgressReporter({ setStatus, logger }),
    };
    const { responseText } = await runInThread(deps.sessions, deps.runAgent, text, agentDeps, deps.profile);

    if (isNoReply(responseText)) {
      await setStatus({ status: '' });
      return;
    }

    // Stream response in thread with feedback buttons
    const streamer = sayStream();
    await streamer.append({ markdown_text: responseText });
    const feedbackBlocks = buildFeedbackBlocks();
    await streamer.stop({ blocks: feedbackBlocks });
  } catch (e) {
    logger.error(`Failed to handle message: ${e}`);
    await say({
      text: deps.profile().error(e),
      thread_ts: event.thread_ts || event.ts,
    });
  }
}
