const CACHE_TTL_MS = 60 * 60 * 1000;
const MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g;

/**
 * @param {string} text
 * @returns {string[]} The ids of the users tagged in the text, each once, in the order they first appear.
 */
export function mentionedUserIds(text) {
  return [...new Set([...text.matchAll(MENTION)].map((match) => match[1]))];
}

/**
 * @param {Pick<import('@slack/web-api').WebClient, 'users'>} client
 * @param {string} id
 * @returns {Promise<string | null>} The names, username and bot flag as one line, or null when Slack has none or the lookup fails.
 */
async function describeUser(client, id) {
  try {
    const { user } = await client.users.info({ user: id });
    const names = new Set([user?.real_name, user?.profile?.display_name]);
    names.delete(undefined);
    names.delete('');
    const parts = [...names];
    if (user?.name) parts.push(`@${user.name}`);
    if (user?.is_bot) parts.push('bot');
    return parts.length > 0 ? parts.join(', ') : null;
  } catch (e) {
    console.warn(`Could not look up Slack user ${id}: ${e}`);
    return null;
  }
}

/**
 * Slack users by id, each looked up once until its entry expires. A failed lookup is not kept.
 */
export class UserDirectory {
  /**
   * @param {number} [ttlMs]
   * @param {() => number} [now]
   */
  constructor(ttlMs = CACHE_TTL_MS, now = Date.now) {
    /** @private */
    this._ttlMs = ttlMs;
    /** @private */
    this._now = now;
    /** @private @type {Map<string, { expires: number, description: Promise<string | null> }>} */
    this._entries = new Map();
  }

  /**
   * @param {Pick<import('@slack/web-api').WebClient, 'users'>} client
   * @param {string} id
   * @returns {Promise<string | null>}
   */
  lookup(client, id) {
    const hit = this._entries.get(id);
    if (hit && hit.expires > this._now()) return hit.description;
    const description = describeUser(client, id).then((found) => {
      if (found === null && this._entries.get(id)?.description === description) this._entries.delete(id);
      return found;
    });
    this._entries.set(id, { expires: this._now() + this._ttlMs, description });
    return description;
  }
}

export const userDirectory = new UserDirectory();

/**
 * Put who each tagged user is after their tag, as `<@U123> (Jane Doe, @jane.doe)`. The tag stays so it can be used to mention them back. A tag whose lookup fails is left as it was.
 * @param {Pick<import('@slack/web-api').WebClient, 'users'>} client
 * @param {string} text
 * @param {{ skip?: string, directory?: UserDirectory }} [options] - `skip` is a user id to leave alone, such as the app's own.
 * @returns {Promise<string>}
 */
export async function resolveMentions(client, text, { skip, directory = userDirectory } = {}) {
  const ids = mentionedUserIds(text).filter((id) => id !== skip);
  if (ids.length === 0) return text;
  const described = new Map(
    await Promise.all(ids.map(async (id) => /** @type {const} */ ([id, await directory.lookup(client, id)]))),
  );
  return text.replace(MENTION, (tag, id) => {
    const description = described.get(id);
    return description ? `<@${id}> (${description})` : tag;
  });
}
