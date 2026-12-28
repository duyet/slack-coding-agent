import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from './config.js';
import { MAX_UPLOAD_BYTES } from './uploads.js';
import { getWorkspacesRoot } from './workspaces.js';

/**
 * @returns {string} The hidden folder inside the workspaces root where attached files are saved, so the file tools can read them.
 */
export function attachmentsRoot() {
  return path.join(getWorkspacesRoot(loadConfig().workspacesDir), '.slack-files');
}

/**
 * @typedef {Object} SlackFile
 * @property {string} id
 * @property {string | null} [name]
 * @property {string} [mimetype]
 * @property {number} [size]
 * @property {string} [mode]
 * @property {boolean} [is_external]
 * @property {string} [url_private]
 * @property {string} [url_private_download]
 */

/**
 * @typedef {{ name: string, path: string } | { name: string, error: string }} SavedFile
 */

/**
 * @param {SlackFile} file
 * @returns {string} A name with no folder part, prefixed with the file id so files in one message never collide.
 */
function safeFilename(file) {
  const base = path
    .basename(file.name ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '');
  return `${file.id}-${base || 'file'}`;
}

/**
 * @param {SlackFile} file
 * @param {string} token
 * @param {string} dir
 * @param {typeof globalThis.fetch} fetchFile
 * @returns {Promise<SavedFile>}
 */
async function downloadSlackFile(file, token, dir, fetchFile) {
  const name = file.name ?? file.id;
  const url = file.url_private_download ?? file.url_private;
  if (file.mode === 'tombstone' || file.mode === 'hidden_by_limit') return { name, error: 'the file is not available' };
  if (file.is_external || file.mode === 'external') return { name, error: 'the file is stored outside Slack' };
  if (!url) return { name, error: 'Slack gave no download link' };
  if ((file.size ?? 0) > MAX_UPLOAD_BYTES) {
    return { name, error: `${file.size} bytes, the limit is ${MAX_UPLOAD_BYTES}` };
  }
  const target = path.join(dir, safeFilename(file));
  if (existsSync(target)) return { name, path: target };
  try {
    const response = await fetchFile(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) return { name, error: `download failed with HTTP ${response.status}` };
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.startsWith('text/html') && file.mimetype !== 'text/html') {
      return { name, error: 'Slack returned a login page, the app may be missing the files:read scope' };
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_UPLOAD_BYTES)
      return { name, error: `${bytes.length} bytes, the limit is ${MAX_UPLOAD_BYTES}` };
    mkdirSync(dir, { recursive: true });
    const partial = `${target}.part`;
    writeFileSync(partial, bytes);
    renameSync(partial, target);
    return { name, path: target };
  } catch (e) {
    return { name, error: `download failed: ${e}` };
  }
}

/**
 * Save the files attached to a Slack message so the agent can read them.
 * @param {{ files: SlackFile[], token: string, dir: string, fetch?: typeof globalThis.fetch }} options
 * @returns {Promise<SavedFile[]>}
 */
export function downloadSlackFiles({ files, token, dir, fetch = globalThis.fetch }) {
  return Promise.all(files.map((file) => downloadSlackFile(file, token, dir, fetch)));
}

/**
 * @param {SavedFile} file
 * @returns {string}
 */
export function describeSavedFile(file) {
  return 'path' in file ? `${file.name}: ${file.path}` : `${file.name}: not saved, ${file.error}`;
}

/**
 * The message text followed by where its attached files were saved, or the text alone when nothing is attached.
 * @param {{
 *   text: string,
 *   files: SlackFile[] | undefined,
 *   token: string,
 *   dir: string,
 *   profile: import('./profile.js').Profile,
 *   fetch?: typeof globalThis.fetch,
 * }} options
 * @returns {Promise<string>}
 */
export async function withAttachments({ text, files, token, dir, profile, fetch }) {
  if (!files?.length) return text;
  const saved = await downloadSlackFiles({ files, token, dir, fetch });
  const lines = saved.map((file) => `- ${describeSavedFile(file)}`);
  return profile.render('prompts/attachments.md', { text, files: lines.join('\n') });
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Delete the per-message folders in `root` that were last written more than `retentionDays` ago. Only real folders directly inside `root` are touched.
 * @param {{ root: string, retentionDays: number, now?: Date }} options
 * @returns {number} How many folders were deleted.
 */
export function removeExpiredAttachments({ root, retentionDays, now = new Date() }) {
  if (!existsSync(root)) return 0;
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  let removed = 0;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(root, entry.name);
    if (statSync(folder).mtimeMs >= cutoff) continue;
    rmSync(folder, { recursive: true, force: true });
    removed += 1;
  }
  return removed;
}

/**
 * Delete expired attached files now and once a day after, reading the retention from the config each time.
 * @param {Pick<import('@slack/bolt').Logger, 'error'>} logger
 * @returns {() => void} Stops the daily cleanup.
 */
export function startAttachmentCleanup(logger) {
  const clean = () => {
    try {
      removeExpiredAttachments({ root: attachmentsRoot(), retentionDays: loadConfig().files.retentionDays });
    } catch (e) {
      logger.error(`Could not clean up attached files: ${e}`);
    }
  };
  clean();
  const timer = setInterval(clean, DAY_MS);
  timer.unref();
  return () => clearInterval(timer);
}
