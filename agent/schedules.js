import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const CRON_FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 6 },
];

/**
 * @typedef {Object} Schedule
 * @property {string} name - File name without `.md`.
 * @property {string} cron - Five fields: minute hour day-of-month month day-of-week, in local time.
 * @property {string} channel - Slack channel id to post in.
 * @property {string} prompt - The markdown body sent to the agent.
 */

/**
 * @param {string} field
 * @param {{ min: number, max: number }} range
 * @returns {Set<number>}
 */
function parseCronField(field, range) {
  const values = new Set();
  for (const part of field.split(',')) {
    const [base, stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    const [from, to] =
      base === '*'
        ? [range.min, range.max]
        : base.includes('-')
          ? base.split('-').map(Number)
          : [Number(base), stepText === undefined ? Number(base) : range.max];
    if (![from, to, step].every(Number.isInteger) || step < 1 || from < range.min || to > range.max || from > to) {
      throw new Error(`Invalid cron field: ${field}`);
    }
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

/**
 * @param {string} cron
 * @returns {(date: Date) => boolean}
 */
export function parseCron(cron) {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error(`Cron needs 5 fields: ${cron}`);
  const [minutes, hours, days, months, weekdays] = fields.map((field, i) => parseCronField(field, CRON_FIELDS[i]));
  return (date) =>
    minutes.has(date.getMinutes()) &&
    hours.has(date.getHours()) &&
    days.has(date.getDate()) &&
    months.has(date.getMonth() + 1) &&
    weekdays.has(date.getDay());
}

/**
 * @param {string} name
 * @param {string} source - Markdown with a `---` front matter block holding `cron` and `channel`.
 * @returns {Schedule}
 */
export function parseSchedule(name, source) {
  const match = source.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) throw new Error(`Schedule ${name} needs a --- front matter block`);
  const meta = Object.fromEntries(
    match[1]
      .split('\n')
      .map((line) => line.match(/^(\w+):\s*(.*)$/))
      .filter((entry) => entry !== null)
      .map((entry) => [entry[1], entry[2].trim().replace(/^["']|["']$/g, '')]),
  );
  if (!meta.cron || !meta.channel) throw new Error(`Schedule ${name} needs cron and channel`);
  parseCron(meta.cron);
  return { name, cron: meta.cron, channel: meta.channel, prompt: match[2].trim() };
}

/**
 * @param {string[]} dirs - Profile folders, later ones override earlier ones by file name.
 * @returns {{ schedules: Schedule[], errors: string[] }}
 */
export function loadSchedules(dirs) {
  /** @type {Map<string, string>} */
  const files = new Map();
  for (const dir of dirs) {
    const schedulesDir = path.join(dir, 'schedules');
    if (!existsSync(schedulesDir)) continue;
    for (const file of readdirSync(schedulesDir).filter((entry) => entry.endsWith('.md'))) {
      files.set(path.basename(file, '.md'), path.join(schedulesDir, file));
    }
  }
  const schedules = [];
  const errors = [];
  for (const [name, file] of files) {
    try {
      schedules.push(parseSchedule(name, readFileSync(file, 'utf8')));
    } catch (e) {
      errors.push(/** @type {Error} */ (e).message);
    }
  }
  return { schedules, errors };
}

/**
 * Check schedules at the start of every minute and run the ones that are due.
 * @param {Object} args
 * @param {() => string[]} args.dirs - Read on every tick so edits apply without a restart.
 * @param {(schedule: Schedule) => Promise<void>} args.run
 * @param {(message: string) => void} args.onError
 * @returns {() => void} Stops the scheduler.
 */
export function startScheduler({ dirs, run, onError }) {
  /** @type {Set<string>} */
  const running = new Set();
  /** @type {NodeJS.Timeout} */
  let timer;

  function runDue() {
    const now = new Date();
    const { schedules, errors } = loadSchedules(dirs());
    for (const error of errors) onError(error);
    for (const schedule of schedules) {
      if (running.has(schedule.name) || !parseCron(schedule.cron)(now)) continue;
      running.add(schedule.name);
      run(schedule)
        .catch((e) => onError(`Schedule ${schedule.name} failed: ${e}`))
        .finally(() => running.delete(schedule.name));
    }
  }

  function tick() {
    try {
      runDue();
    } catch (e) {
      onError(`Schedules skipped this minute: ${e}`);
    }
    timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));
  }

  timer = setTimeout(tick, 60_000 - (Date.now() % 60_000));
  return () => clearTimeout(timer);
}
