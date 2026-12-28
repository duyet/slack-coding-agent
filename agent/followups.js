import { randomUUID } from 'node:crypto';

/**
 * @typedef {Object} Followup
 * @property {string} label
 * @property {string} prompt
 * @property {string} channelId
 * @property {string} threadTs
 */

/**
 * Follow-up prompts kept server side, keyed by the short id a button carries. Oldest drop first.
 * @param {number} [limit]
 */
export function createFollowupStore(limit = 500) {
  /** @type {Map<string, Followup>} */
  const entries = new Map();

  return {
    /**
     * @param {Followup} followup
     * @returns {string}
     */
    add(followup) {
      const id = randomUUID().slice(0, 12);
      entries.set(id, followup);
      if (entries.size > limit) entries.delete(/** @type {string} */ (entries.keys().next().value));
      return id;
    },

    /**
     * Remove and return a follow-up, so each button fires once.
     * @param {string} id
     * @returns {Followup | undefined}
     */
    take(id) {
      const followup = entries.get(id);
      entries.delete(id);
      return followup;
    },

    get size() {
      return entries.size;
    },
  };
}

/** @typedef {ReturnType<typeof createFollowupStore>} FollowupStore */

export const followupStore = createFollowupStore();
