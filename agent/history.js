import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @typedef {'mention' | 'dm' | 'thread' | 'command' | 'schedule' | 'alert' | 'followup'} AgentSource
 */

/**
 * @typedef {Object} HistoryRecord
 * @property {string} at - ISO time the run started.
 * @property {AgentSource | 'unknown'} source
 * @property {string} userId
 * @property {string} channelId
 * @property {string} threadTs
 * @property {string} messageTs
 * @property {string | null} sessionId
 * @property {string} prompt - The text handed to runAgent.
 * @property {string} response
 * @property {string[]} files - Names of the files attached to the message.
 * @property {string[]} tools - Tool names in the order the agent called them.
 * @property {number} durationMs - Wall-clock time of the whole run.
 * @property {number | null} numTurns
 * @property {number | null} costUsd - Cost of this run alone, or null when the cost of the resumed session before it is unknown.
 * @property {number | null} sessionCostUsd - Running cost of the whole session as the SDK reports it.
 * @property {{ inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheCreationTokens: number } | null} usage
 * @property {string | null} model
 * @property {boolean} isError
 * @property {string | null} error
 */

/**
 * @typedef {Object} RunLog
 * @property {string[]} responseParts
 * @property {string[]} tools
 * @property {string | null} model
 * @property {import('@anthropic-ai/claude-agent-sdk').SDKResultMessage | null} result
 */

/**
 * @returns {RunLog}
 */
export function createRunLog() {
  return { responseParts: [], tools: [], model: null, result: null };
}

/**
 * Fold one SDK message into the log of the run it belongs to.
 * @param {RunLog} log
 * @param {import('@anthropic-ai/claude-agent-sdk').SDKMessage} message
 * @returns {void}
 */
export function trackMessage(log, message) {
  if (message.type === 'assistant') {
    if (message.parent_tool_use_id === null && message.message.model) log.model = message.message.model;
    for (const block of message.message.content) {
      if (block.type === 'text') log.responseParts.push(block.text);
      if (block.type === 'tool_use') log.tools.push(block.name);
    }
  }
  if (message.type === 'result') log.result = message;
}

/**
 * @param {RunLog} log
 * @param {unknown} failure
 * @returns {string | null}
 */
function errorMessage(log, failure) {
  if (failure) return failure instanceof Error ? failure.message : String(failure);
  const { result } = log;
  if (!result) return null;
  if (result.subtype !== 'success') {
    return result.errors?.length ? `${result.subtype}: ${result.errors.join('; ')}` : result.subtype;
  }
  return result.is_error ? result.result : null;
}

const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const RESUME_LOOKBACK_DAYS = 3;

/** @type {Map<string, number>} */
const sessionCosts = new Map();

/**
 * The SDK reports a resumed session's cost as a running total, so the cost of one run is the difference from the run before it.
 * @param {string} dir
 * @param {string} sessionId
 * @returns {number | null} The running cost the session had after its last recorded run, or null when none is on record.
 */
function lastSessionCost(dir, sessionId) {
  const known = sessionCosts.get(sessionId);
  if (known !== undefined) return known;
  let names;
  try {
    names = readdirSync(dir).filter((name) => DAY_FILE.test(name));
  } catch {
    return null;
  }
  for (const name of names.sort().reverse().slice(0, RESUME_LOOKBACK_DAYS)) {
    const lines = readFileSync(path.join(dir, name), 'utf8').split('\n');
    for (const line of lines.reverse()) {
      try {
        const record = JSON.parse(line);
        if (record.sessionId === sessionId && Number.isFinite(record.sessionCostUsd)) return record.sessionCostUsd;
      } catch {}
    }
  }
  return null;
}

/**
 * @param {Object} run
 * @param {Date} run.startedAt
 * @param {number} run.durationMs
 * @param {string} run.text
 * @param {import('./agent.js').AgentDeps | undefined} run.deps
 * @param {RunLog} run.log
 * @param {unknown} [run.failure] - What the run threw, if it did.
 * @param {number | null} run.previousCostUsd - Running cost of the session before this run, null when unknown.
 * @returns {HistoryRecord}
 */
function buildRecord({ startedAt, durationMs, text, deps, log, previousCostUsd, failure = undefined }) {
  const { result } = log;
  const usage = result?.usage;
  const error = errorMessage(log, failure);
  return {
    at: startedAt.toISOString(),
    source: deps?.source ?? 'unknown',
    userId: deps?.userId ?? '',
    channelId: deps?.channelId ?? '',
    threadTs: deps?.threadTs ?? '',
    messageTs: deps?.messageTs ?? '',
    sessionId: result?.session_id ?? null,
    prompt: text,
    response: log.responseParts.join('\n'),
    files: deps?.fileNames ?? [],
    tools: log.tools,
    durationMs,
    numTurns: result?.num_turns ?? null,
    costUsd: result && previousCostUsd !== null ? Number((result.total_cost_usd - previousCostUsd).toFixed(8)) : null,
    sessionCostUsd: result?.total_cost_usd ?? null,
    usage: usage
      ? {
          inputTokens: usage.input_tokens,
          outputTokens: usage.output_tokens,
          cacheReadTokens: usage.cache_read_input_tokens,
          cacheCreationTokens: usage.cache_creation_input_tokens,
        }
      : null,
    model: log.model ?? (result ? (Object.keys(result.modelUsage ?? {})[0] ?? null) : null),
    isError: error !== null,
    error,
  };
}

/**
 * Append the run as one line to the file of its UTC day. A failed write is logged and never thrown.
 * @param {{ enabled: boolean, dir: string }} history
 * @param {Object} run
 * @param {string | undefined} run.resumedSessionId - The session the run continued, if any.
 * @param {Date} run.startedAt
 * @param {number} run.durationMs
 * @param {string} run.text
 * @param {import('./agent.js').AgentDeps | undefined} run.deps
 * @param {RunLog} run.log
 * @param {unknown} [run.failure]
 * @returns {void}
 */
export function recordRun(history, { resumedSessionId, ...run }) {
  if (!history.enabled) return;
  try {
    const previousCostUsd = resumedSessionId ? lastSessionCost(history.dir, resumedSessionId) : 0;
    const record = buildRecord({ ...run, previousCostUsd });
    mkdirSync(history.dir, { recursive: true });
    appendFileSync(path.join(history.dir, `${record.at.slice(0, 10)}.jsonl`), `${JSON.stringify(record)}\n`);
    if (record.sessionId && record.sessionCostUsd !== null) sessionCosts.set(record.sessionId, record.sessionCostUsd);
  } catch (e) {
    console.warn(`Could not write conversation history to ${history.dir}: ${e}`);
  }
}
