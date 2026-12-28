import { APPROVAL_ACTION_ID } from '../../agent/approvals.js';
import { FOLLOWUP_ACTION_PATTERN } from '../../agent/blocks.js';
import { handleApprovalButton } from './approval-buttons.js';
import { handleFeedbackButton } from './feedback-buttons.js';
import { handleFollowupButton } from './followup-buttons.js';

/**
 * Register action listeners with the Bolt app.
 * @param {import('@slack/bolt').App} app
 * @returns {void}
 */
export function register(app) {
  app.action('feedback', handleFeedbackButton);
  app.action(APPROVAL_ACTION_ID, handleApprovalButton);
  app.action(FOLLOWUP_ACTION_PATTERN, handleFollowupButton);
}
