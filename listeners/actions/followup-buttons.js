import { FOLLOWUP_ACTION_PATTERN } from '../../agent/blocks.js';
import { followupStore } from '../../agent/followups.js';
import { currentProfile, runAgent } from '../../agent/index.js';
import { sessionStore } from '../../thread-context/index.js';
import { runInThread } from '../../thread-context/thread-queue.js';
import { buildReplyMessage } from '../views/feedback-builder.js';

/**
 * @typedef {Object} FollowupHandlerDeps
 * @property {typeof runAgent} runAgent
 * @property {typeof currentProfile} profile
 * @property {import('../../agent/followups.js').FollowupStore} followups
 * @property {import('../../thread-context/thread-queue.js').ThreadSessions} sessions
 */

/** @type {FollowupHandlerDeps} */
const defaultDeps = { runAgent, profile: currentProfile, followups: followupStore, sessions: sessionStore };

/**
 * @param {any[]} blocks
 * @param {string} chosen
 * @returns {any[]}
 */
function replaceFollowupButtons(blocks, chosen) {
  return blocks.map((block) =>
    block.type === 'actions' &&
    block.elements.some((/** @type {{ action_id?: string }} */ element) =>
      FOLLOWUP_ACTION_PATTERN.test(element.action_id ?? ''),
    )
      ? { type: 'context', elements: [{ type: 'mrkdwn', text: chosen }] }
      : block,
  );
}

/**
 * Run a follow-up button's stored prompt in its thread as the user who clicked it.
 * @param {import('@slack/bolt').AllMiddlewareArgs & import('@slack/bolt').SlackActionMiddlewareArgs<import('@slack/bolt').BlockButtonAction>} args
 * @param {FollowupHandlerDeps} [deps]
 * @returns {Promise<void>}
 */
export async function handleFollowupButton({ ack, body, client, context, logger }, deps = defaultDeps) {
  await ack();
  const profile = deps.profile();
  const userId = body.user.id;
  const channelId = /** @type {string} */ (body.channel?.id);
  const followup = deps.followups.take(/** @type {string} */ (body.actions[0].value));

  if (!followup || followup.channelId !== channelId) {
    await client.chat.postEphemeral({
      channel: channelId,
      user: userId,
      thread_ts: body.message?.thread_ts,
      text: profile.text('slack/followup-unknown.md'),
    });
    return;
  }

  const { label, prompt, threadTs } = followup;
  const chosen = profile.render('slack/followup-chosen.md', { label, user: userId });
  try {
    await client.chat.update({
      channel: channelId,
      ts: /** @type {string} */ (body.message?.ts),
      text: body.message?.text ?? chosen,
      blocks: replaceFollowupButtons(body.message?.blocks ?? [], chosen),
    });
  } catch (e) {
    logger.warn(`Could not replace follow-up buttons: ${e}`);
  }

  try {
    const agentDeps = {
      client,
      userId,
      channelId,
      threadTs,
      messageTs: /** @type {string} */ (body.message?.ts),
      source: /** @type {const} */ ('followup'),
      userToken: context.userToken,
    };
    const { responseText } = await runInThread(deps.sessions, deps.runAgent, prompt, agentDeps, deps.profile);
    await client.chat.postMessage({
      channel: channelId,
      thread_ts: threadTs,
      ...buildReplyMessage(responseText),
    });
  } catch (e) {
    logger.error(`Failed to run follow-up: ${e}`);
    await client.chat.postMessage({ channel: channelId, thread_ts: threadTs, text: profile.error(e) });
  }
}
