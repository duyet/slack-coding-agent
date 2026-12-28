import assert from 'node:assert';
import { describe, it } from 'node:test';

import { alertSource, extractAlertText, isAlert } from '../../agent/alerts.js';

const grafanaAlert = {
  channel: 'C_ALERTS',
  ts: '1700000000.000100',
  bot_id: 'B_GRAFANA',
  bot_profile: { name: 'Grafana' },
  text: '',
  attachments: [
    {
      color: '#D63232',
      title: '[FIRING:1] HighErrorRate checkout-api (prod)',
      title_link: 'https://grafana.example.com/alerting/list',
      text: '**Firing**\nValue: B=7.2\nLabels:\n - alertname = HighErrorRate\n - service = checkout-api',
      footer: 'Grafana v11.0.0',
      fallback: '[FIRING:1] HighErrorRate checkout-api (prod)',
    },
  ],
};

const alertmanagerAlert = {
  channel: 'C_OPS',
  ts: '1700000000.000200',
  bot_id: 'B_ALERTMANAGER',
  username: 'alertmanager',
  text: '',
  attachments: [
    {
      pretext: 'Production cluster',
      title: '[FIRING:2] DiskAlmostFull',
      text: 'Disk usage above 90% on node-a and node-b',
      fields: [
        { title: 'severity', value: 'critical', short: true },
        { title: 'instance', value: 'node-a:9100', short: true },
      ],
      fallback: '[FIRING:2] DiskAlmostFull',
    },
  ],
};

const blocksAlert = {
  channel: 'C_OPS',
  ts: '1700000000.000300',
  bot_id: 'B_ERRORS',
  text: 'New issue in web-app',
  blocks: [
    { type: 'header', text: { type: 'plain_text', text: 'TypeError in web-app' } },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: "Cannot read properties of undefined (reading 'id')" },
      fields: [
        { type: 'mrkdwn', text: '*Events:* 42' },
        { type: 'mrkdwn', text: '*Release:* 1.4.2' },
      ],
    },
    { type: 'context', elements: [{ type: 'mrkdwn', text: 'First seen 5 minutes ago' }] },
    {
      type: 'rich_text',
      elements: [
        {
          type: 'rich_text_section',
          elements: [
            { type: 'text', text: 'cc ' },
            { type: 'user', user_id: 'U_SELF' },
            { type: 'text', text: ' see ' },
            { type: 'link', url: 'https://errors.example.com/issues/1', text: 'issue' },
          ],
        },
      ],
    },
  ],
};

const identity = { botId: 'B_SELF', botUserId: 'U_SELF' };

describe('extractAlertText', () => {
  it('reads Grafana alerts whose content is only in attachments', () => {
    const text = extractAlertText(grafanaAlert);
    assert.match(text, /\[FIRING:1\] HighErrorRate checkout-api \(prod\) \(https:\/\/grafana\.example\.com/);
    assert.match(text, /service = checkout-api/);
    assert.match(text, /Grafana v11/);
  });

  it('reads Alertmanager pretext and fields as title: value', () => {
    const text = extractAlertText(alertmanagerAlert);
    assert.match(text, /Production cluster/);
    assert.match(text, /DiskAlmostFull/);
    assert.match(text, /severity: critical/);
    assert.match(text, /instance: node-a:9100/);
  });

  it('reads header, section, fields, context and rich text blocks', () => {
    const text = extractAlertText(blocksAlert);
    for (const part of ['New issue in web-app', 'TypeError in web-app', '*Events:* 42', 'First seen', '<@U_SELF>']) {
      assert.ok(text.includes(part), part);
    }
    assert.match(text, /issue \(https:\/\/errors\.example\.com\/issues\/1\)/);
  });

  it('falls back to the attachment fallback when nothing else is there', () => {
    assert.strictEqual(
      extractAlertText({ attachments: [{ fallback: 'Build failed on main' }] }),
      'Build failed on main',
    );
  });

  it('does not repeat text that the blocks already contain', () => {
    const message = {
      text: 'Deploy done',
      blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Deploy done' } }],
    };
    assert.strictEqual(extractAlertText(message), 'Deploy done');
  });
});

describe('isAlert', () => {
  const alerts = { bots: ['B_GRAFANA', 'B_ERRORS'], channels: ['C_ALERTS'] };

  it('takes a listed bot in a watched channel without a mention', () => {
    assert.strictEqual(isAlert(grafanaAlert, alerts, identity), true);
  });

  it('takes a listed bot that mentions the app outside watched channels, even inside blocks', () => {
    assert.strictEqual(isAlert(blocksAlert, alerts, identity), true);
    const inText = { channel: 'C_OTHER', ts: '1', bot_id: 'B_GRAFANA', text: 'hey <@U_SELF> look' };
    assert.strictEqual(isAlert(inText, alerts, identity), true);
  });

  it('ignores a listed bot that neither mentions the app nor posts in a watched channel', () => {
    assert.strictEqual(isAlert({ ...grafanaAlert, channel: 'C_OTHER' }, alerts, identity), false);
  });

  it('ignores bots that are not listed, and humans', () => {
    assert.strictEqual(isAlert(alertmanagerAlert, alerts, identity), false);
    assert.strictEqual(isAlert({ channel: 'C_ALERTS', ts: '1', user: 'U_HUMAN', text: 'x' }, alerts, identity), false);
  });

  it('never takes its own messages, even when listed and in a watched channel', () => {
    const own = { channel: 'C_ALERTS', ts: '1', bot_id: 'B_SELF', text: 'reply' };
    assert.strictEqual(isAlert(own, { bots: ['B_SELF'], channels: ['C_ALERTS'] }, identity), false);
    const ownUser = { ...own, bot_id: 'B_GRAFANA', user: 'U_SELF' };
    assert.strictEqual(isAlert(ownUser, alerts, identity), false);
  });
});

describe('alertSource', () => {
  it('names the bot by profile name, then username, then id', () => {
    assert.strictEqual(alertSource(grafanaAlert), 'Grafana');
    assert.strictEqual(alertSource(alertmanagerAlert), 'alertmanager');
    assert.strictEqual(alertSource(blocksAlert), 'B_ERRORS');
  });
});
