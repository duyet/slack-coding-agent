import { mentionedUserIds, resolveMentions } from './slack-users.js';

export const NO_REPLY = '<no-reply>';

/**
 * Whether the agent chose to stay silent instead of answering. The run's text blocks are joined, so a note written before the token still counts as silence.
 * @param {string} text
 * @returns {boolean}
 */
export function isNoReply(text) {
  return text.trim().endsWith(NO_REPLY);
}

/**
 * Where the agent is talking, how the message reached it and who asked, for the system prompt. The channel and the thread link are left out when Slack cannot give them.
 * @param {import('./profile.js').Profile} profile
 * @param {import('./agent.js').AgentDeps} deps
 * @returns {Promise<string>}
 */
export async function conversationPrompt(profile, deps) {
  const { client, channelId, threadTs, messageTs, messageText, userId, botUserId, source } = deps;
  const [requester, link, channel, tagged] = await Promise.all([
    userId ? resolveMentions(client, `<@${userId}>`) : '',
    permalink(client, channelId, threadTs),
    channelKind(profile, client, channelId),
    taggedPeople(client, messageText, botUserId),
  ]);
  const sourceFile = `prompts/source/${source}.md`;
  return profile
    .render('prompts/conversation.md', {
      channelId,
      threadTs,
      channel: channel ? profile.render('prompts/conversation-channel.md', { kind: channel }) : '',
      latest:
        messageTs && messageTs !== threadTs ? profile.render('prompts/conversation-latest.md', { messageTs }) : '',
      source: source && profile.has(sourceFile) ? profile.text(sourceFile) : '',
      tagged: tagged ? profile.render('prompts/conversation-tagged.md', { people: tagged }) : '',
      requester: requester ? profile.render('prompts/conversation-requester.md', { requester }) : '',
      link: link ? profile.render('prompts/conversation-link.md', { link }) : '',
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * @param {import('@slack/web-api').WebClient} client
 * @param {string | undefined} text
 * @param {string | undefined} botUserId
 * @returns {Promise<string>} Who the message tags besides the app, one tag and description each, or an empty string.
 */
async function taggedPeople(client, text, botUserId) {
  const ids = mentionedUserIds(text ?? '').filter((id) => id !== botUserId);
  if (ids.length === 0) return '';
  return resolveMentions(client, ids.map((id) => `<@${id}>`).join('; '));
}

/**
 * @param {import('./profile.js').Profile} profile
 * @param {import('@slack/web-api').WebClient} client
 * @param {string} channelId
 * @returns {Promise<string | null>} The channel's name and kind in words, or null when Slack cannot say.
 */
async function channelKind(profile, client, channelId) {
  try {
    const { channel } = await client.conversations.info({ channel: channelId });
    if (!channel) return null;
    const kind = channel.is_im ? 'dm' : channel.is_mpim ? 'group-dm' : channel.is_private ? 'private' : 'public';
    return profile.render(`prompts/channel-kind/${kind}.md`, { name: channel.name ?? '' });
  } catch (e) {
    console.warn(`Could not get channel ${channelId}: ${e}`);
    return null;
  }
}

/**
 * @param {import('@slack/web-api').WebClient} client
 * @param {string} channel
 * @param {string} threadTs
 * @returns {Promise<string | null>}
 */
async function permalink(client, channel, threadTs) {
  try {
    const { permalink } = await client.chat.getPermalink({ channel, message_ts: threadTs });
    return permalink ?? null;
  } catch (e) {
    console.warn(`Could not get a link to thread ${channel}:${threadTs}: ${e}`);
    return null;
  }
}
