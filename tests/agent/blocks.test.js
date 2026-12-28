import assert from 'node:assert';
import { describe, it } from 'node:test';

import { buildFollowupActions, FOLLOWUP_ACTION_PATTERN, parseBlockMessage } from '../../agent/blocks.js';

const report = [
  { type: 'header', text: { type: 'plain_text', text: 'Nightly build' } },
  { type: 'section', text: { type: 'mrkdwn', text: '*3* jobs failed' } },
  { type: 'section', fields: [{ type: 'mrkdwn', text: '*Passed*\n41' }] },
  { type: 'divider' },
  { type: 'context', elements: [{ type: 'plain_text', text: 'Updated just now' }] },
  { type: 'image', image_url: 'https://example.com/chart.png', alt_text: 'Failures per day' },
];

const table = {
  type: 'table',
  column_settings: [{ is_wrapped: true }, { align: 'right' }],
  rows: [
    [
      { type: 'raw_text', text: 'Team' },
      { type: 'raw_text', text: 'Jobs' },
    ],
    [
      { type: 'raw_text', text: 'Alpha' },
      { type: 'raw_number', value: 3, text: '3' },
    ],
  ],
};

describe('parseBlockMessage', () => {
  it('accepts one table block', () => {
    assert.strictEqual(parseBlockMessage({ text: 'Jobs', blocks: [report[0], table] }).ok, true);
  });

  it('rejects a second table because Slack allows one per message', () => {
    const result = parseBlockMessage({ text: 'Jobs', blocks: [table, table] });
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /one table/);
  });

  it('rejects tables over Slack limits and unknown cell types', () => {
    const cell = { type: 'raw_text', text: 'x' };
    const wide = { type: 'table', rows: [Array.from({ length: 21 }, () => cell)] };
    const long = { type: 'table', rows: Array.from({ length: 101 }, () => [cell]) };
    const odd = { type: 'table', rows: [[{ type: 'mrkdwn', text: 'x' }]] };
    for (const block of [wide, long, odd]) {
      assert.strictEqual(parseBlockMessage({ text: 't', blocks: [block] }).ok, false);
    }
  });

  it('accepts the allowed block types with buttons', () => {
    const result = parseBlockMessage({
      text: 'Nightly build: 3 failed',
      blocks: report,
      buttons: [{ label: 'Show failures', prompt: 'List the failed jobs', style: 'primary' }],
    });
    assert.strictEqual(result.ok, true);
  });

  it('rejects block types the agent may not post', () => {
    const result = parseBlockMessage({ text: 't', blocks: [{ type: 'input', label: 'x' }] });
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /blocks\.0/);
  });

  it('rejects model-built actions so every button goes through the follow-up store', () => {
    const result = parseBlockMessage({
      text: 't',
      blocks: [{ type: 'actions', elements: [{ type: 'button', url: 'https://example.com' }] }],
    });
    assert.strictEqual(result.ok, false);
  });

  it('rejects images that are not https', () => {
    const result = parseBlockMessage({
      text: 't',
      blocks: [{ type: 'image', image_url: 'http://example.com/a.png', alt_text: 'a' }],
    });
    assert.strictEqual(result.ok, false);
  });

  it('rejects a section with neither text nor fields, and unknown keys', () => {
    assert.strictEqual(parseBlockMessage({ text: 't', blocks: [{ type: 'section' }] }).ok, false);
    assert.strictEqual(parseBlockMessage({ text: 't', blocks: [{ type: 'divider', block_id: 'x' }] }).ok, false);
  });

  it('rejects text over Slack limits', () => {
    const header = { type: 'header', text: { type: 'plain_text', text: 'x'.repeat(151) } };
    assert.strictEqual(parseBlockMessage({ text: 't', blocks: [header] }).ok, false);
    const section = { type: 'section', text: { type: 'mrkdwn', text: 'x'.repeat(3001) } };
    assert.strictEqual(parseBlockMessage({ text: 't', blocks: [section] }).ok, false);
  });

  it('caps blocks at 50 counting the button row, and buttons at 5', () => {
    const dividers = (n) => Array.from({ length: n }, () => ({ type: 'divider' }));
    const button = { label: 'Next', prompt: 'Do the next step' };
    assert.strictEqual(parseBlockMessage({ text: 't', blocks: dividers(50) }).ok, true);
    const full = parseBlockMessage({ text: 't', blocks: dividers(50), buttons: [button] });
    assert.strictEqual(full.ok, false);
    assert.match(full.error, /50/);
    const many = parseBlockMessage({ text: 't', blocks: dividers(1), buttons: Array(6).fill(button) });
    assert.strictEqual(many.ok, false);
  });
});

describe('buildFollowupActions', () => {
  it('gives each button a unique routed action id and only the store id as value', () => {
    const block = buildFollowupActions([
      { id: 'a1', label: 'Yes', prompt: 'secret-ish prompt', style: 'primary' },
      { id: 'b2', label: 'No', prompt: 'other' },
    ]);
    const ids = block.elements.map((e) => /** @type {any} */ (e).action_id);
    assert.strictEqual(new Set(ids).size, 2);
    assert.ok(ids.every((id) => FOLLOWUP_ACTION_PATTERN.test(id)));
    assert.deepStrictEqual(
      block.elements.map((e) => /** @type {any} */ (e).value),
      ['a1', 'b2'],
    );
    assert.doesNotMatch(JSON.stringify(block), /prompt/);
  });
});
