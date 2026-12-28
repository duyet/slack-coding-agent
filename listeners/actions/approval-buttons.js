import { answerApproval } from '../../agent/approvals.js';
import { currentProfile } from '../../agent/index.js';

/**
 * Handle Approve / Reject clicks on an approval prompt.
 * @param {import('@slack/bolt').AllMiddlewareArgs & import('@slack/bolt').SlackActionMiddlewareArgs<import('@slack/bolt').BlockButtonAction>} args
 * @returns {Promise<void>}
 */
export async function handleApprovalButton({ ack, body, client, logger }) {
  await ack();
  const action = body.actions[0];
  const decision = action.action_id === 'approval_approve' ? 'approve' : 'reject';
  const result = answerApproval(/** @type {string} */ (action.value), decision, body.user.id);
  if (result === 'settled') return;

  logger.info(`Approval click ignored: ${result} (user ${body.user.id})`);
  const text = currentProfile().text(`slack/approval-${result}.md`);
  await client.chat.postEphemeral({
    channel: /** @type {string} */ (body.channel?.id),
    user: body.user.id,
    thread_ts: body.message?.thread_ts,
    text,
  });
}
