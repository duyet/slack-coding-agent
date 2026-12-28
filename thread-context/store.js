import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @typedef {Object} StoreEntry
 * @property {string} sessionId
 * @property {number} timestamp
 * @property {string} [lastTs] - Slack ts of the newest thread message the session has seen.
 */

/**
 * @param {unknown} value
 * @returns {value is StoreEntry}
 */
function isEntry(value) {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (/** @type {StoreEntry} */ (value).sessionId) === 'string' &&
    Number.isFinite(/** @type {StoreEntry} */ (value).timestamp)
  );
}

/**
 * Session ID store with TTL-based cleanup. Kept in a JSON file when one is given, so threads survive a restart.
 */
export class SessionStore {
  /**
   * @param {number} [ttlSeconds=86400]
   * @param {number} [maxEntries=1000]
   * @param {string} [file] - JSON file the store reads on creation and rewrites on every change.
   */
  constructor(ttlSeconds = 86400, maxEntries = 1000, file = undefined) {
    /** @type {Map<string, StoreEntry>} */
    this._store = new Map();
    /** @private @type {number} */
    this._ttlSeconds = ttlSeconds;
    /** @private @type {number} */
    this._maxEntries = maxEntries;
    /** @private @type {string | undefined} */
    this._file = file;
    this._load();
    this._cleanup();
  }

  /**
   * @param {string} channelId
   * @param {string} threadTs
   * @returns {string | null}
   */
  getSession(channelId, threadTs) {
    const key = `${channelId}:${threadTs}`;
    const entry = this._store.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > this._ttlSeconds * 1000) {
      this._store.delete(key);
      return null;
    }
    return entry.sessionId;
  }

  /**
   * @param {string} channelId
   * @param {string} threadTs
   * @returns {string | null}
   */
  getLastTs(channelId, threadTs) {
    if (!this.getSession(channelId, threadTs)) return null;
    return this._store.get(`${channelId}:${threadTs}`)?.lastTs ?? null;
  }

  /**
   * @param {string} channelId
   * @param {string} threadTs
   * @param {string} sessionId
   * @param {string} [lastTs]
   * @returns {void}
   */
  setSession(channelId, threadTs, sessionId, lastTs = undefined) {
    const key = `${channelId}:${threadTs}`;
    this._store.delete(key);
    this._store.set(key, {
      sessionId,
      timestamp: Date.now(),
      ...(lastTs ? { lastTs } : {}),
    });
    this._cleanup();
    this._save();
  }

  /**
   * @private
   * @returns {void}
   */
  _load() {
    if (!this._file) return;
    let raw;
    try {
      raw = readFileSync(this._file, 'utf8');
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== 'ENOENT') {
        console.warn(`Ignoring unreadable sessions file ${this._file}: ${e}`);
      }
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      for (const [key, entry] of Object.entries(parsed)) {
        if (isEntry(entry)) this._store.set(key, entry);
      }
    } catch (e) {
      console.warn(`Ignoring corrupt sessions file ${this._file}: ${e}`);
    }
  }

  /**
   * @private
   * @returns {void}
   */
  _save() {
    if (!this._file) return;
    const tmp = `${this._file}.${process.pid}.tmp`;
    mkdirSync(path.dirname(this._file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(this._store)));
    renameSync(tmp, this._file);
  }

  /**
   * @private
   * @returns {void}
   */
  _cleanup() {
    const now = Date.now();
    for (const [key, entry] of this._store) {
      if (now - entry.timestamp > this._ttlSeconds * 1000) {
        this._store.delete(key);
      }
    }
    if (this._store.size > this._maxEntries) {
      const sorted = [...this._store.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp);
      const toRemove = sorted.slice(0, this._store.size - this._maxEntries);
      for (const [key] of toRemove) {
        this._store.delete(key);
      }
    }
  }
}
