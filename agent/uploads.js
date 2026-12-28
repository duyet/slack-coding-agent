import { statSync } from 'node:fs';
import path from 'node:path';

import { isReadable } from './workspaces.js';

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/**
 * Check that a file the model wants to upload sits inside the workspaces and is small enough.
 * @param {import('./workspaces.js').Root[]} roots - The first root is the working directory that relative paths resolve against.
 * @param {string} target
 * @param {import('./workspaces.js').AccessOptions} [options]
 * @returns {{ ok: true, path: string } | { ok: false, error: string }}
 */
export function checkUploadPath(roots, target, options = {}) {
  if (!isReadable(roots, target, options)) {
    const dirs = roots.map(({ dir }) => dir).join(', ');
    return { ok: false, error: `Upload denied: files must be inside the workspaces: ${dirs}.` };
  }
  const absolute = path.resolve(roots[0].dir, target);
  let stats;
  try {
    stats = statSync(absolute);
  } catch {
    return { ok: false, error: `Upload failed: ${target} does not exist.` };
  }
  if (!stats.isFile()) return { ok: false, error: `Upload failed: ${target} is not a file.` };
  if (stats.size > MAX_UPLOAD_BYTES) {
    return { ok: false, error: `Upload denied: ${stats.size} bytes, the limit is ${MAX_UPLOAD_BYTES}.` };
  }
  return { ok: true, path: absolute };
}

/**
 * @typedef {Object} ThreadUpload
 * @property {import('@slack/web-api').WebClient} client
 * @property {string} channelId
 * @property {string} threadTs
 * @property {Buffer} file
 * @property {string} filename
 * @property {string} [title]
 * @property {string} [altText]
 * @property {string} [comment]
 */

/**
 * Upload a file into a Slack thread.
 * @param {ThreadUpload} upload
 * @returns {Promise<string>} The file permalink, or an empty string when Slack does not return one.
 */
export async function uploadToThread({ client, channelId, threadTs, file, filename, title, altText, comment }) {
  const result = await client.files.uploadV2({
    channel_id: channelId,
    thread_ts: threadTs,
    file,
    filename,
    ...(title && { title }),
    ...(altText && { alt_text: altText }),
    ...(comment && { initial_comment: comment }),
  });
  const completions = /** @type {Array<{ files?: Array<{ permalink?: string }> }>} */ (
    /** @type {any} */ (result).files ?? []
  );
  return completions.flatMap((completion) => completion.files ?? [])[0]?.permalink ?? '';
}
