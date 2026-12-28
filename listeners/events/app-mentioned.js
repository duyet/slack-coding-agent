import path from 'node:path';

import { isNoReply } from '../../agent/conversation.js';
import { createProgressReporter } from '../../agent/progress.js';
import { withAttachments } from '../../agent/slack-files.js';
import { runInThread } from '../../thread-context/thread-queue.js';
import { buildFeedbackBlocks } from '../views/feedback-builder.js';
import { handleAlert } from './alert.js';
import { defaultUserMessageDeps } from './message.js';

/**
 * Remove the bot's own mention and keep every other user mention.
 * @param {string} text
 * @param {string | undefined} botUserId
 * @returns {string}
 */
export function stripBotMention(text, botUserId) {
  if (!botUserId) return text.trim();
  return text.replace(new RegExp(`<@${botUserId}(\\|[^>]*)?>`, 'g'), '').trim();
}

/**
 * Handle app_mention events and run the agent.
 * @param {import('@slack/bolt').AllMiddlewareArgs & import('@slack/bolt').SlackEventMiddlewareArgs<'app_mention'>} args
 * @param {import('./message.js').UserMessageHandlerDeps} [deps]
 * @returns {Promise<void>}
 */
export async function handleAppMentioned(
  { client, context, event, logger, say, sayStream, setStatus },
  deps = defaultUserMessageDeps,
) {
  if (event.bot_id) {
    await handleAlert({ client, context, event, logger, setStatus });
    return;
  }

  try {
    const channelId = event.channel;
    const text = event.text || '';
    const threadTs = event.thread_ts || event.ts;
    const userId = /** @type {string} */ (context.userId);
    const profile = deps.profile();

    if (!stripBotMention(text, context.botUserId) && !event.files?.length) {
      await say({
        text: profile.text('slack/greeting.md'),
        thread_ts: threadTs,
      });
      return;
    }

    // Set assistant thread status with loading messages
    const { status, messages } = profile.thinking();
    await setStatus({ status, loading_messages: messages });
    const prompt = await withAttachments({
      text: text.trim(),
      files: /** @type {import('../../agent/slack-files.js').SlackFile[] | undefined} */ (event.files),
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
      messageText: text,
      source: /** @type {const} */ ('mention'),
      fileNames: event.files?.map((file) => file.name ?? ''),
      userToken: context.userToken,
      botUserId: context.botUserId,
      onProgress: createProgressReporter({ setStatus, logger }),
    };
    const { responseText } = await runInThread(deps.sessions, deps.runAgent, prompt, agentDeps, deps.profile);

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
    logger.error(`Failed to handle app mention: ${e}`);
    await say({
      text: deps.profile().error(e),
      thread_ts: event.thread_ts || event.ts,
    });
  }
}
