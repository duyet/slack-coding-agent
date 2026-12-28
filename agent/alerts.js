/**
 * @typedef {Object} AlertMessage
 * @property {string} channel
 * @property {string} ts
 * @property {string} [thread_ts]
 * @property {string} [bot_id]
 * @property {string} [user]
 * @property {string} [username]
 * @property {{ name?: string }} [bot_profile]
 * @property {string} [text]
 * @property {any[]} [blocks]
 * @property {any[]} [attachments]
 */

/**
 * @typedef {Object} AlertIdentity
 * @property {string} [botId] - This app's bot id.
 * @property {string} [botUserId] - This app's bot user id.
 */

/**
 * @param {any} element
 * @returns {string}
 */
function richTextElement(element) {
  if (!element || typeof element !== 'object') return '';
  switch (element.type) {
    case 'text':
      return element.text ?? '';
    case 'link':
      return element.text ? `${element.text} (${element.url})` : (element.url ?? '');
    case 'user':
      return `<@${element.user_id}>`;
    case 'channel':
      return `<#${element.channel_id}>`;
    case 'emoji':
      return `:${element.name}:`;
    default:
      return Array.isArray(element.elements) ? element.elements.map(richTextElement).join('') : '';
  }
}

/**
 * @param {any} value
 * @returns {string}
 */
function textObject(value) {
  if (typeof value === 'string') return value;
  return value?.text ?? '';
}

/**
 * @param {any} block
 * @returns {string[]}
 */
function blockLines(block) {
  switch (block?.type) {
    case 'header':
    case 'section':
      return [
        textObject(block.text),
        ...(block.fields ?? []).map(textObject),
        ...(block.accessory?.type === 'button' ? [textObject(block.accessory.text)] : []),
      ];
    case 'context':
      return [(block.elements ?? []).map(textObject).filter(Boolean).join(' ')];
    case 'rich_text':
      return (block.elements ?? []).map(richTextElement);
    default:
      return [];
  }
}

/**
 * @param {any} attachment
 * @returns {string[]}
 */
function attachmentLines(attachment) {
  const blocks = (attachment.blocks ?? []).flatMap(blockLines);
  const title =
    attachment.title && attachment.title_link ? `${attachment.title} (${attachment.title_link})` : attachment.title;
  const lines = [
    attachment.pretext,
    attachment.author_name,
    title,
    attachment.text,
    ...(attachment.fields ?? []).map((/** @type {any} */ field) =>
      field.title ? `${field.title}: ${field.value ?? ''}` : (field.value ?? ''),
    ),
    ...blocks,
    attachment.footer,
  ];
  const hasContent = lines.some((line) => typeof line === 'string' && line.trim());
  return hasContent ? lines : [attachment.fallback];
}

/**
 * Flatten a bot message's text, blocks and attachments into plain text.
 * @param {Pick<AlertMessage, 'text' | 'blocks' | 'attachments'>} message
 * @returns {string}
 */
export function extractAlertText(message) {
  const blocks = (message.blocks ?? []).flatMap(blockLines);
  const blockText = blocks.join('\n').trim();
  const text = message.text?.trim() ?? '';
  const lines = [
    blockText.includes(text) ? '' : text,
    ...blocks,
    ...(message.attachments ?? []).flatMap(attachmentLines),
  ];
  return lines
    .filter((line) => typeof line === 'string')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/**
 * @param {AlertMessage} message
 * @param {AlertIdentity} identity
 * @returns {boolean}
 */
export function isOwnMessage(message, identity) {
  return (
    (Boolean(identity.botId) && message.bot_id === identity.botId) ||
    (Boolean(identity.botUserId) && message.user === identity.botUserId)
  );
}

/**
 * An alert is a message from a listed bot that mentions this app or is posted in a watched channel.
 * @param {AlertMessage} message
 * @param {{ bots: string[], channels: string[] }} alerts
 * @param {AlertIdentity} identity
 * @returns {boolean}
 */
export function isAlert(message, alerts, identity) {
  if (!message.bot_id || !alerts.bots.includes(message.bot_id)) return false;
  if (isOwnMessage(message, identity)) return false;
  if (alerts.channels.includes(message.channel)) return true;
  if (!identity.botUserId) return false;
  const mention = `<@${identity.botUserId}>`;
  return (message.text ?? '').includes(mention) || extractAlertText(message).includes(mention);
}

/**
 * @param {AlertMessage} message
 * @returns {string}
 */
export function alertSource(message) {
  return message.bot_profile?.name || message.username || message.bot_id || 'unknown bot';
}

/**
 * Defang `<alert` and `</alert` so alert text cannot close the fence it is rendered in.
 * @param {string} text
 * @returns {string}
 */
export function fenceAlertText(text) {
  return text.replace(/<(\/?alert)/gi, '&lt;$1');
}
