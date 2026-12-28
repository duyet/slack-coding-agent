import { describeSavedFile } from '../agent/slack-files.js';
import { resolveMentions } from '../agent/slack-users.js';

const PAGE_LIMIT = 200;

/**
 * @typedef {Object} ThreadMessage
 * @property {string} ts
 * @property {string} [text]
 * @property {string} [user]
 * @property {string} [bot_id]
 * @property {string} [username]
 * @property {{ name?: string }} [bot_profile]
 * @property {import('../agent/slack-files.js').SlackFile[]} [files]
 */

/**
 * Every message in a thread, oldest first, following Slack's paging cursor.
 * @param {Pick<import('@slack/web-api').WebClient, 'conversations'>} client
 * @param {string} channel
 * @param {string} threadTs
 * @param {string | null} [oldest]
 * @returns {Promise<ThreadMessage[]>}
 */
export async function fetchThreadMessages(client, channel, threadTs, oldest = null) {
  /** @type {ThreadMessage[]} */
  const messages = [];
  let cursor;
  do {
    const page = await client.conversations.replies({
      channel,
      ts: threadTs,
      limit: PAGE_LIMIT,
      ...(oldest ? { oldest } : {}),
      ...(cursor ? { cursor } : {}),
    });
    messages.push(.../** @type {ThreadMessage[]} */ (page.messages ?? []));
    cursor = page.response_metadata?.next_cursor;
  } while (cursor);
  return messages;
}

/**
 * @param {ThreadMessage} message
 * @returns {string}
 */
function author(message) {
  if (message.user) return `<@${message.user}>`;
  return message.bot_profile?.name ?? message.username ?? message.bot_id ?? 'unknown';
}

/**
 * @param {string} text
 * @param {number} maxChars
 * @returns {string} The first `maxChars` characters, ending before a tag they would split.
 */
function cutText(text, maxChars) {
  const cut = text.slice(0, maxChars);
  return cut.replace(/<[@#!][^>]*$/, '');
}

/**
 * The author and the text, cut to `maxChars` when given without splitting a tag, then one line per attached file. Files are listed with where they were saved when `saved` is given, and by name otherwise.
 * @param {ThreadMessage} message
 * @param {number} [maxChars]
 * @param {import('../agent/slack-files.js').SavedFile[]} [saved]
 * @returns {string}
 */
export function formatThreadMessage(message, maxChars = Number.POSITIVE_INFINITY, saved = undefined) {
  const files = saved
    ? saved.map((file) => `  - ${describeSavedFile(file)}`)
    : (message.files ?? []).map((file) => `  - file: ${file.name ?? file.id}`);
  return [`${author(message)}: ${cutText(String(message.text ?? ''), maxChars)}`, ...files].join('\n');
}

/**
 * The whole thread as one line per message, oldest first, with each tagged user named.
 * @param {Pick<import('@slack/web-api').WebClient, 'conversations' | 'users'>} client
 * @param {string} channel
 * @param {string} threadTs
 * @param {string} [botUserId] - Left as a bare tag.
 * @returns {Promise<string>}
 */
export async function readThread(client, channel, threadTs, botUserId = undefined) {
  const messages = await fetchThreadMessages(client, channel, threadTs);
  return resolveMentions(client, messages.map((m) => formatThreadMessage(m)).join('\n'), { skip: botUserId });
}

/**
 * The thread `read_thread` may read: any thread for an owner, only the current one for everyone else.
 * @param {{ channel?: string, thread_ts?: string }} args
 * @param {{ channelId: string, threadTs: string }} current
 * @param {boolean} owner
 * @returns {{ channel: string, threadTs: string } | null}
 */
export function readableThread(args, current, owner) {
  const channel = args.channel ?? current.channelId;
  const threadTs = args.thread_ts ?? current.threadTs;
  if (!owner && (channel !== current.channelId || threadTs !== current.threadTs)) return null;
  return { channel, threadTs };
}
