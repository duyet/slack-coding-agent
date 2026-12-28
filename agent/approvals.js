import { randomUUID } from 'node:crypto';

export const APPROVAL_ACTION_ID = /^approval_(approve|reject)$/;

/** @typedef {'approved' | 'rejected' | 'expired'} ApprovalOutcome */

/**
 * @typedef {Object} PendingApproval
 * @property {string[]} owners
 * @property {(outcome: ApprovalOutcome, userId?: string) => void} settle
 */

/** @type {Map<string, PendingApproval>} */
const pending = new Map();

/**
 * Post an Approve / Reject prompt and wait until an owner answers or the timeout passes.
 * @param {Object} args
 * @param {import('@slack/web-api').WebClient} args.client
 * @param {string} args.channelId
 * @param {string} args.threadTs
 * @param {string} args.summary - What will happen, shown to the approver.
 * @param {string} args.prompt - The approval message, already rendered.
 * @param {string[]} args.owners - Slack user ids allowed to answer.
 * @param {number} args.timeoutMs
 * @returns {Promise<{ outcome: ApprovalOutcome, userId?: string }>}
 */
export async function requestApproval({ client, channelId, threadTs, summary, prompt, owners, timeoutMs }) {
  const id = randomUUID();
  const posted = await client.chat.postMessage({
    channel: channelId,
    thread_ts: threadTs,
    text: prompt,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: prompt } },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            style: 'primary',
            text: { type: 'plain_text', text: 'Approve' },
            action_id: 'approval_approve',
            value: id,
          },
          {
            type: 'button',
            style: 'danger',
            text: { type: 'plain_text', text: 'Reject' },
            action_id: 'approval_reject',
            value: id,
          },
        ],
      },
    ],
  });

  const result = await new Promise((resolve) => {
    const timer = setTimeout(() => settle('expired'), timeoutMs);
    /** @type {PendingApproval['settle']} */
    function settle(outcome, userId) {
      clearTimeout(timer);
      pending.delete(id);
      resolve({ outcome, userId });
    }
    pending.set(id, { owners, settle });
  });

  const by = result.userId ? ` by <@${result.userId}>` : '';
  await client.chat.update({
    channel: channelId,
    ts: /** @type {string} */ (posted.ts),
    text: `${result.outcome}${by}: ${summary}`,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: `*${result.outcome}*${by}\n${summary}` } }],
  });
  return result;
}

/**
 * @param {string} id
 * @param {'approve' | 'reject'} decision
 * @param {string} userId
 * @returns {'settled' | 'unknown' | 'not-owner'}
 */
export function answerApproval(id, decision, userId) {
  const entry = pending.get(id);
  if (!entry) return 'unknown';
  if (!entry.owners.includes(userId)) return 'not-owner';
  entry.settle(decision === 'approve' ? 'approved' : 'rejected', userId);
  return 'settled';
}
