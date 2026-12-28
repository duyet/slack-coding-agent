import { loadConfig } from '../agent/config.js';
import { SessionStore } from './store.js';

export const sessionStore = new SessionStore(undefined, undefined, loadConfig().sessionsFile);
