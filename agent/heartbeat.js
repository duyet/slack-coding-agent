import { renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { configFilePath } from './config.js';

/**
 * @returns {string} The file a watchdog reads to learn the bot is alive and connected to Slack.
 */
export function heartbeatFile() {
  return path.join(path.dirname(configFilePath()), 'heartbeat');
}

/**
 * @param {string} file
 * @param {string} content
 */
function writeAtomically(file, content) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, file);
}

/**
 * Write the current time to a file every interval while the Slack socket is connected.
 * @param {Object} options
 * @param {{ on: (event: string, listener: () => void) => unknown, off: (event: string, listener: () => void) => unknown }} options.socket - Emits "connected" and "disconnected".
 * @param {string} options.file
 * @param {number} [options.intervalMs]
 * @param {() => number} [options.now]
 * @param {(file: string, content: string) => void} [options.write]
 * @param {(error: unknown) => void} [options.onError]
 * @returns {() => void} Stops the heartbeat.
 */
export function startHeartbeat({
  socket,
  file,
  intervalMs = 60000,
  now = Date.now,
  write = writeAtomically,
  onError = () => {},
}) {
  let connected = false;

  const beat = () => {
    if (!connected) return;
    try {
      write(file, new Date(now()).toISOString());
    } catch (e) {
      onError(e);
    }
  };

  const onConnected = () => {
    connected = true;
    beat();
  };
  const onDisconnected = () => {
    connected = false;
  };

  socket.on('connected', onConnected);
  socket.on('disconnected', onDisconnected);
  const timer = setInterval(beat, intervalMs);
  timer.unref();

  return () => {
    clearInterval(timer);
    socket.off('connected', onConnected);
    socket.off('disconnected', onDisconnected);
    connected = false;
  };
}
