import path from 'node:path';

import { attachmentsRoot, downloadSlackFiles } from '../agent/slack-files.js';
import { resolveMentions } from '../agent/slack-users.js';
import { fetchThreadMessages, formatThreadMessage } from './thread-history.js';

export class ThreadQueue {
  constructor() {
    /** @private @type {Map<string, Promise<void>>} */
    this._tails = new Map();
  }

  /**
   * Run the task after every earlier task for the same thread has settled. Other threads are not held up.
   * @template T
   * @param {string} channelId
   * @param {string} threadTs
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  run(channelId, threadTs, task) {
    const key = `${channelId}:${threadTs}`;
    const result = (this._tails.get(key) ?? Promise.resolve()).then(task);
    const tail = result.then(
      () => {},
      () => {},
    );
    this._tails.set(key, tail);
    tail.then(() => {
      if (this._tails.get(key) === tail) this._tails.delete(key);
    });
    return result;
  }
}

export const threadQueue = new ThreadQueue();

const HISTORY_MAX_MESSAGES = 200;
const HISTORY_MAX_CHARS_PER_MESSAGE = 4000;

/**
 * @typedef {Object} ThreadSessions
 * @property {(channel: string, ts: string) => string | null} getSession
 * @property {(channel: string, ts: string) => string | null} getLastTs
 * @property {(channel: string, ts: string, id: string, lastTs?: string) => void} setSession
 */

/**
 * @typedef {Object} ThreadFiles
 * @property {typeof fetch} fetch
 * @property {() => string} root - Folder where each message's attached files are saved.
 */

/** @type {ThreadFiles} */
const defaultThreadFiles = { fetch: globalThis.fetch, root: attachmentsRoot };

/**
 * Thread messages after `afterTs` and before the current message, oldest first, keeping the newest when there are too many.
 * @param {import('../agent/agent.js').AgentDeps} agentDeps
 * @param {string | null} afterTs
 * @param {ThreadFiles} files
 * @returns {Promise<{ lines: string[], omitted: number }>}
 */
async function unseenThreadMessages(agentDeps, afterTs, files) {
  const { client, channelId, threadTs, messageTs } = agentDeps;
  const messages = await fetchThreadMessages(client, channelId, threadTs, afterTs);
  const unseen = messages.filter(
    (m) => m.ts !== messageTs && Number(m.ts) < Number(messageTs) && (!afterTs || Number(m.ts) > Number(afterTs)),
  );
  const kept = unseen.slice(-HISTORY_MAX_MESSAGES);
  const token = /** @type {string} */ (client.token);
  const lines = await Promise.all(
    kept.map(async (m) => {
      const saved = m.files?.length
        ? await downloadSlackFiles({
            files: m.files,
            token,
            dir: path.join(files.root(), `${channelId}-${m.ts}`),
            fetch: files.fetch,
          })
        : undefined;
      return resolveMentions(client, formatThreadMessage(m, HISTORY_MAX_CHARS_PER_MESSAGE, saved), {
        skip: agentDeps.botUserId,
      });
    }),
  );
  return {
    lines,
    omitted: unseen.length - kept.length,
  };
}

/**
 * Resume the thread's session, run the agent and store the session it ends with, one run at a time per thread.
 * Thread messages the session has not seen are put before the text.
 * @param {ThreadSessions} sessions
 * @param {typeof import('../agent/agent.js').runAgent} runAgent
 * @param {string} text
 * @param {import('../agent/agent.js').AgentDeps} agentDeps
 * @param {() => import('../agent/profile.js').Profile} profile
 * @param {ThreadQueue} [queue]
 * @param {ThreadFiles} [files]
 * @returns {ReturnType<typeof import('../agent/agent.js').runAgent>}
 */
export function runInThread(
  sessions,
  runAgent,
  text,
  agentDeps,
  profile,
  queue = threadQueue,
  files = defaultThreadFiles,
) {
  const { channelId, threadTs, messageTs } = agentDeps;
  return queue.run(channelId, threadTs, async () => {
    const existingSessionId = sessions.getSession(channelId, threadTs);
    const named = await resolveMentions(agentDeps.client, text, { skip: agentDeps.botUserId });
    let prompt = named;
    if (threadTs !== messageTs) {
      const afterTs = existingSessionId ? sessions.getLastTs(channelId, threadTs) : null;
      try {
        const { lines, omitted } = await unseenThreadMessages(agentDeps, afterTs, files);
        if (lines.length > 0) {
          const current = profile();
          prompt = current.render('prompts/thread-history.md', {
            messages: lines.join('\n'),
            omitted: omitted > 0 ? current.render('prompts/thread-history-omitted.md', { count: String(omitted) }) : '',
            text: named,
          });
        }
      } catch (e) {
        console.warn(`Could not read thread ${channelId}:${threadTs} history: ${e}`);
      }
    }
    const result = await runAgent(prompt, existingSessionId ?? undefined, agentDeps);
    if (result.sessionId) sessions.setSession(channelId, threadTs, result.sessionId, messageTs);
    return result;
  });
}
