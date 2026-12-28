import { z } from 'zod';

export const MAX_BLOCKS = 50;
export const MAX_BUTTONS = 5;
export const MAX_TABLE_ROWS = 100;
export const MAX_TABLE_COLUMNS = 20;
export const FOLLOWUP_ACTION_ID = 'agent_followup';
export const FOLLOWUP_ACTION_PATTERN = /^agent_followup_/;

/** @param {number} max */
const mrkdwn = (max) => z.strictObject({ type: z.literal('mrkdwn'), text: z.string().min(1).max(max) });
/** @param {number} max */
const plainText = (max) =>
  z.strictObject({ type: z.literal('plain_text'), text: z.string().min(1).max(max), emoji: z.boolean().optional() });

const tableCell = z.union([
  z.strictObject({ type: z.literal('raw_text'), text: z.string().min(1) }),
  z.strictObject({ type: z.literal('raw_number'), value: z.number(), text: z.string().min(1) }),
  z.strictObject({ type: z.literal('rich_text'), elements: z.array(z.record(z.string(), z.unknown())).min(1) }),
]);

const blockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('header'), text: plainText(150) }),
  z
    .strictObject({
      type: z.literal('section'),
      text: mrkdwn(3000).optional(),
      fields: z.array(mrkdwn(2000)).min(1).max(10).optional(),
    })
    .refine((block) => block.text || block.fields, 'A section needs text or fields.'),
  z.strictObject({ type: z.literal('divider') }),
  z.strictObject({
    type: z.literal('context'),
    elements: z
      .array(z.union([mrkdwn(2000), plainText(2000)]))
      .min(1)
      .max(10),
  }),
  z.strictObject({
    type: z.literal('image'),
    image_url: z.url({ protocol: /^https$/ }).max(3000),
    alt_text: z.string().min(1).max(2000),
  }),
  z.strictObject({
    type: z.literal('table'),
    rows: z.array(z.array(tableCell).min(1).max(MAX_TABLE_COLUMNS)).min(1).max(MAX_TABLE_ROWS),
    column_settings: z
      .array(
        z.strictObject({ align: z.enum(['left', 'center', 'right']).optional(), is_wrapped: z.boolean().optional() }),
      )
      .max(MAX_TABLE_COLUMNS)
      .optional(),
  }),
]);

export const buttonSchema = z.strictObject({
  label: z.string().min(1).max(75),
  prompt: z.string().min(1).max(4000),
  style: z.enum(['primary', 'danger']).optional(),
});

export const blockMessageSchema = z.strictObject({
  text: z.string().min(1).max(4000),
  blocks: z.array(blockSchema).min(1),
  buttons: z.array(buttonSchema).max(MAX_BUTTONS).optional(),
});

/** @typedef {z.infer<typeof blockMessageSchema>} BlockMessage */
/** @typedef {z.infer<typeof buttonSchema>} FollowupButton */

/**
 * Check a block message from the model. Errors read as instructions the model can act on.
 * @param {unknown} input
 * @returns {{ ok: true, message: BlockMessage } | { ok: false, error: string }}
 */
export function parseBlockMessage(input) {
  const parsed = blockMessageSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'input'}: ${issue.message}`);
    return { ok: false, error: `Blocks rejected, fix and retry.\n${issues.join('\n')}` };
  }
  const total = parsed.data.blocks.length + (parsed.data.buttons?.length ? 1 : 0);
  if (total > MAX_BLOCKS) {
    return { ok: false, error: `Blocks rejected: ${total} blocks, Slack allows ${MAX_BLOCKS} including the buttons.` };
  }
  const tables = parsed.data.blocks.filter((block) => block.type === 'table').length;
  if (tables > 1) {
    return { ok: false, error: `Blocks rejected: ${tables} table blocks, Slack allows one table per message.` };
  }
  return { ok: true, message: parsed.data };
}

/**
 * @param {Array<FollowupButton & { id: string }>} buttons
 * @returns {import('@slack/types').ActionsBlock}
 */
export function buildFollowupActions(buttons) {
  return {
    type: 'actions',
    elements: buttons.map(({ id, label, style }) => ({
      type: 'button',
      text: { type: 'plain_text', text: label },
      action_id: `${FOLLOWUP_ACTION_ID}_${id}`,
      value: id,
      ...(style && { style }),
    })),
  };
}
