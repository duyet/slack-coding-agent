import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { loadConfig } from '../agent/config.js';

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const NO_USER = '(none)';

/**
 * @typedef {Object} Row
 * @property {string} key
 * @property {number} runs
 * @property {number} costUsd
 */

/**
 * @typedef {Object} Summary
 * @property {number} runs
 * @property {number} errors
 * @property {number} errorRate
 * @property {number} costUsd
 * @property {{ input: number, output: number, cacheRead: number, cacheCreation: number }} tokens
 * @property {{ p50: number, p95: number }} durationMs
 * @property {Row[]} byDay
 * @property {Row[]} bySource
 * @property {Row[]} topUsers
 * @property {Row[]} topChannels
 * @property {{ key: string, calls: number }[]} topTools
 */

/**
 * @param {number} value
 * @returns {number}
 */
function money(value) {
  return Math.round(value * 1e6) / 1e6;
}

/**
 * @param {number[]} sorted - Ascending.
 * @param {number} fraction
 * @returns {number} The nearest-rank percentile, 0 for no values.
 */
function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  return sorted[Math.max(Math.ceil(fraction * sorted.length) - 1, 0)];
}

/**
 * @param {Record<string, any>[]} records
 * @param {(record: Record<string, any>) => string} keyOf
 * @returns {Row[]}
 */
function group(records, keyOf) {
  /** @type {Map<string, Row>} */
  const rows = new Map();
  for (const record of records) {
    const key = keyOf(record);
    const row = rows.get(key) ?? { key, runs: 0, costUsd: 0 };
    row.runs += 1;
    row.costUsd += record.costUsd ?? 0;
    rows.set(key, row);
  }
  return [...rows.values()].map((row) => ({ ...row, costUsd: money(row.costUsd) }));
}

/**
 * @param {Row[]} rows
 * @param {number} top
 * @returns {Row[]}
 */
function busiest(rows, top) {
  return rows.sort((a, b) => b.runs - a.runs || b.costUsd - a.costUsd || a.key.localeCompare(b.key)).slice(0, top);
}

/**
 * Aggregate history records. Days are UTC. A record with no cost or usage counts as zero.
 * @param {Record<string, any>[]} records
 * @param {{ top?: number }} [options] - How many rows to keep in each ranking.
 * @returns {Summary}
 */
export function summarize(records, { top = 10 } = {}) {
  const errors = records.filter((record) => record.isError).length;
  const durations = records.map((record) => record.durationMs).filter(Number.isFinite);
  durations.sort((a, b) => a - b);

  const tokens = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
  /** @type {Map<string, number>} */
  const toolCalls = new Map();
  let costUsd = 0;
  for (const record of records) {
    costUsd += record.costUsd ?? 0;
    tokens.input += record.usage?.inputTokens ?? 0;
    tokens.output += record.usage?.outputTokens ?? 0;
    tokens.cacheRead += record.usage?.cacheReadTokens ?? 0;
    tokens.cacheCreation += record.usage?.cacheCreationTokens ?? 0;
    for (const tool of record.tools ?? []) toolCalls.set(tool, (toolCalls.get(tool) ?? 0) + 1);
  }

  return {
    runs: records.length,
    errors,
    errorRate: records.length ? errors / records.length : 0,
    costUsd: money(costUsd),
    tokens,
    durationMs: { p50: percentile(durations, 0.5), p95: percentile(durations, 0.95) },
    byDay: group(records, (record) => String(record.at).slice(0, 10)).sort((a, b) => a.key.localeCompare(b.key)),
    bySource: busiest(
      group(records, (record) => record.source ?? 'unknown'),
      top,
    ),
    topUsers: busiest(
      group(records, (record) => record.userId || NO_USER),
      top,
    ),
    topChannels: busiest(
      group(records, (record) => record.channelId || NO_USER),
      top,
    ),
    topTools: [...toolCalls]
      .map(([key, calls]) => ({ key, calls }))
      .sort((a, b) => b.calls - a.calls || a.key.localeCompare(b.key))
      .slice(0, top),
  };
}

/**
 * Read the day files of a history folder in date order. Lines that are not JSON are counted and skipped.
 * @param {string} dir
 * @param {string} [since] - First day to include, as YYYY-MM-DD.
 * @returns {{ records: Record<string, any>[], skipped: number }}
 */
export function readHistory(dir, since = undefined) {
  if (since !== undefined && !DAY.test(since)) throw new Error(`--since must be YYYY-MM-DD, got "${since}"`);
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === 'ENOENT') return { records: [], skipped: 0 };
    throw e;
  }
  /** @type {Record<string, any>[]} */
  const records = [];
  let skipped = 0;
  for (const name of names.filter((file) => DAY_FILE.test(file)).sort()) {
    if (since && name.slice(0, 10) < since) continue;
    for (const line of readFileSync(path.join(dir, name), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        records.push(JSON.parse(line));
      } catch {
        skipped += 1;
      }
    }
  }
  return { records, skipped };
}

/**
 * @param {number} value
 * @returns {string}
 */
const usd = (value) => `$${value.toFixed(2)}`;

/**
 * @param {number} value
 * @returns {string}
 */
const count = (value) => value.toLocaleString('en-US');

/**
 * @param {string} title
 * @param {string[][]} rows
 * @returns {string}
 */
function section(title, rows) {
  const widths = rows.reduce(
    (acc, row) => row.map((cell, i) => Math.max(acc[i] ?? 0, cell.length)),
    /** @type {number[]} */ ([]),
  );
  const body = rows.map(
    (row) => `  ${row.map((cell, i) => (i === 0 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  ')}`,
  );
  return [title, ...body].join('\n');
}

/**
 * @param {Row[]} rows
 * @returns {string[][]}
 */
const rowTable = (rows) =>
  rows.map((row) => [row.key, `${count(row.runs)} ${row.runs === 1 ? 'run' : 'runs'}`, usd(row.costUsd)]);

/**
 * @param {Summary} summary
 * @returns {string}
 */
export function renderReport(summary) {
  const { tokens, durationMs } = summary;
  return [
    section('Runs', [
      ['runs', count(summary.runs)],
      ['errors', count(summary.errors)],
      ['error rate', `${(summary.errorRate * 100).toFixed(1)}%`],
      ['cost', usd(summary.costUsd)],
    ]),
    section('Per day (UTC)', rowTable(summary.byDay)),
    section('Per source', rowTable(summary.bySource)),
    section('Top users', rowTable(summary.topUsers)),
    section('Top channels', rowTable(summary.topChannels)),
    section('Tokens', [
      ['input', count(tokens.input)],
      ['output', count(tokens.output)],
      ['cache read', count(tokens.cacheRead)],
      ['cache creation', count(tokens.cacheCreation)],
    ]),
    section('Duration', [
      ['p50', `${count(durationMs.p50)} ms`],
      ['p95', `${count(durationMs.p95)} ms`],
    ]),
    section(
      'Top tools',
      summary.topTools.map((tool) => [tool.key, `${count(tool.calls)} ${tool.calls === 1 ? 'call' : 'calls'}`]),
    ),
  ].join('\n\n');
}

function main() {
  const { values } = parseArgs({ options: { since: { type: 'string' }, dir: { type: 'string' } } });
  const dir = values.dir ? path.resolve(values.dir) : loadConfig().history.dir;
  const { records, skipped } = readHistory(dir, values.since);
  console.log(`History: ${dir}${values.since ? ` since ${values.since}` : ''}`);
  if (skipped) console.warn(`Skipped ${skipped} lines that are not JSON`);
  if (records.length === 0) {
    console.log('No runs recorded.');
    return;
  }
  console.log(`\n${renderReport(summarize(records))}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
