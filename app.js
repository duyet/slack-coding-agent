import 'dotenv/config';

import { App, LogLevel, SocketModeReceiver } from '@slack/bolt';

import { heartbeatFile, startHeartbeat } from './agent/heartbeat.js';
import { startSchedules, startupProvider } from './agent/index.js';
import { startAttachmentCleanup } from './agent/slack-files.js';
import { registerListeners } from './listeners/index.js';

const receiver = new SocketModeReceiver({
  appToken: /** @type {string} */ (process.env.SLACK_APP_TOKEN),
  logLevel: LogLevel.DEBUG,
});

const app = new App({
  token: process.env.SLACK_BOT_TOKEN,
  receiver,
  logLevel: LogLevel.DEBUG,
  ignoreSelf: false,
});

registerListeners(app);

(async () => {
  const provider = startupProvider();
  startHeartbeat({
    socket: receiver.client,
    file: heartbeatFile(),
    onError: (e) => app.logger.warn(`Heartbeat write failed: ${e}`),
  });
  await app.start();
  startSchedules(app.client, app.logger);
  startAttachmentCleanup(app.logger);
  app.logger.info(`Slack agent is running with the ${provider} provider`);
})();
