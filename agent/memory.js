import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_MEMORY_LENGTH = 500;

const SLACK_USER_ID = /^[UW][A-Z0-9]+$/;
const MEMORY_LINE = /^- (.*?)(?: \(\d{4}-\d{2}-\d{2}(?:, <@[UW][A-Z0-9]+>)?\))?$/;

/**
 * @typedef {'me' | 'team'} MemoryScope
 */

/**
 * @typedef {'saved' | 'duplicate' | 'empty' | 'too-long' | 'full' | 'no-user'} RememberStatus
 */

/**
 * @typedef {'forgot' | 'not-found' | 'empty' | 'no-user'} ForgetStatus
 */

/**
 * @typedef {Object} MemoryStore
 * @property {(scope: MemoryScope, userId?: string) => Promise<string>} read - The saved lines of a scope, or an empty string.
 * @property {(entry: { scope: MemoryScope, userId: string, authorId: string, text: string }) => Promise<{ status: RememberStatus }>} remember - Append one memory, recording the day and who saved it.
 * @property {(entry: { scope: MemoryScope, userId: string, match: string }) => Promise<{ status: ForgetStatus, removed: string[] }>} forget - Drop every memory whose text contains `match`, ignoring case.
 */

/** @type {Map<string, Promise<unknown>>} */
const queues = new Map();

/**
 * Run tasks on one file one after another, so two writers never read the same old content.
 * @template T
 * @param {string} file
 * @param {() => Promise<T>} task
 * @returns {Promise<T>}
 */
function serialized(file, task) {
  const run = (queues.get(file) ?? Promise.resolve()).then(task);
  const tail = run.catch(() => {});
  queues.set(file, tail);
  tail.then(() => {
    if (queues.get(file) === tail) queues.delete(file);
  });
  return run;
}

/**
 * @param {string} text
 * @returns {string}
 */
export function oneLine(text) {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * @param {string} line
 * @returns {string} The memory without its date and author.
 */
function lineText(line) {
  return line.match(MEMORY_LINE)?.[1] ?? line;
}

/**
 * @param {string} content
 * @returns {string[]}
 */
function lines(content) {
  return content.split('\n').filter((line) => line.trim());
}

/**
 * @param {string[]} kept
 * @returns {string}
 */
function serialize(kept) {
  return kept.length ? `${kept.join('\n')}\n` : '';
}

/**
 * @param {string} file
 * @returns {Promise<string>}
 */
async function readIfExists(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return '';
    throw e;
  }
}

let tempCounter = 0;

/**
 * @param {string} file
 * @param {string} content
 * @returns {Promise<void>}
 */
async function writeAtomic(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${tempCounter++}.tmp`;
  await writeFile(temp, content);
  await rename(temp, file);
}

/**
 * Long-term memory kept as markdown lists: `team.md` for facts everyone shares and `users/<slack user id>.md` for one person.
 * @param {Object} options
 * @param {string} options.dir
 * @param {number} options.maxBytes - Largest a single file may grow.
 * @param {() => Date} [options.now]
 * @returns {MemoryStore}
 */
export function createMemoryStore({ dir, maxBytes, now = () => new Date() }) {
  /**
   * @param {MemoryScope} scope
   * @param {string | undefined} userId
   * @returns {string | null} The file of the scope, or null when `me` has no valid Slack user id.
   */
  function fileFor(scope, userId) {
    if (scope === 'team') return path.join(dir, 'team.md');
    return userId && SLACK_USER_ID.test(userId) ? path.join(dir, 'users', `${userId}.md`) : null;
  }

  return {
    async read(scope, userId) {
      const file = fileFor(scope, userId);
      return file ? (await readIfExists(file)).trim() : '';
    },

    async remember({ scope, userId, authorId, text }) {
      const file = fileFor(scope, userId);
      if (!file) return { status: 'no-user' };
      const memory = oneLine(text);
      if (!memory) return { status: 'empty' };
      if (memory.length > MAX_MEMORY_LENGTH) return { status: 'too-long' };
      const author = authorId && SLACK_USER_ID.test(authorId) ? `, <@${authorId}>` : '';
      const line = `- ${memory} (${now().toISOString().slice(0, 10)}${author})`;
      return serialized(file, async () => {
        const existing = lines(await readIfExists(file));
        if (existing.some((current) => lineText(current).toLowerCase() === memory.toLowerCase())) {
          return { status: 'duplicate' };
        }
        const content = serialize([...existing, line]);
        if (Buffer.byteLength(content) > maxBytes) return { status: 'full' };
        await writeAtomic(file, content);
        return { status: 'saved' };
      });
    },

    async forget({ scope, userId, match }) {
      const file = fileFor(scope, userId);
      if (!file) return { status: 'no-user', removed: [] };
      const needle = oneLine(match).toLowerCase();
      if (!needle) return { status: 'empty', removed: [] };
      return serialized(file, async () => {
        const existing = lines(await readIfExists(file));
        const removed = existing.filter((line) => lineText(line).toLowerCase().includes(needle));
        if (!removed.length) return { status: 'not-found', removed: [] };
        await writeAtomic(file, serialize(existing.filter((line) => !removed.includes(line))));
        return { status: 'forgot', removed: removed.map(lineText) };
      });
    },
  };
}

/**
 * The saved memories and when to use the memory tools, for the system prompt. Team memory goes to everyone, personal memory only to its owner.
 * @param {import('./profile.js').Profile} profile
 * @param {MemoryStore} store
 * @param {string | undefined} userId - The person asking, empty for runs the app started itself.
 * @returns {Promise<string>}
 */
export async function memoryPrompt(profile, store, userId) {
  const [team, me] = await Promise.all([recall(store, 'team'), recall(store, 'me', userId)]);
  return profile
    .render('prompts/memory.md', {
      team: team ? profile.render('prompts/memory-team.md', { memories: team }) : '',
      me: me ? profile.render('prompts/memory-me.md', { userId: userId ?? '', memories: me }) : '',
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * @param {MemoryStore} store
 * @param {MemoryScope} scope
 * @param {string} [userId]
 * @returns {Promise<string>}
 */
async function recall(store, scope, userId = undefined) {
  try {
    return await store.read(scope, userId);
  } catch (e) {
    console.warn(`Could not read ${scope} memory: ${e}`);
    return '';
  }
}
