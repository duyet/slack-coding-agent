const CHAIN_SEPARATOR = /\|\||&&|[|;\n]/;
const FORBIDDEN_SYNTAX = /`|\$\(|<\(|>\(|(^|[^0-9&])>|(^|\s)</;

/**
 * @param {string} pattern - A shell glob where `*` matches anything.
 * @returns {RegExp}
 */
function globToRegExp(pattern) {
  const escaped = pattern
    .trim()
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*');
  return new RegExp(`^${escaped}$`, 's');
}

/**
 * @param {string[]} patterns
 * @param {string} command
 * @returns {boolean}
 */
export function matchesAny(patterns, command) {
  return patterns.some((pattern) => globToRegExp(pattern).test(command.trim()));
}

/**
 * @param {string} command
 * @returns {string[]} The simple commands joined by pipes, `&&`, `||`, `;` or newlines.
 */
export function splitCommand(command) {
  return command
    .split(CHAIN_SEPARATOR)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * @typedef {Object} ShellPolicy
 * @property {string[]} allow - Globs every simple command must match.
 * @property {string[]} requireApproval - Globs that also need an owner's approval for the exact command.
 */

/**
 * @param {ShellPolicy} policy
 * @param {Set<string>} approved - Exact commands an owner approved in this run.
 * @param {string} command
 * @returns {{ allowed: true } | { allowed: false, reason: string }}
 */
export function checkCommand(policy, approved, command) {
  if (FORBIDDEN_SYNTAX.test(command)) {
    return { allowed: false, reason: 'Command substitution and file redirects are not allowed.' };
  }
  const parts = splitCommand(command);
  const denied = parts.find((part) => !matchesAny(policy.allow, part));
  if (denied !== undefined) {
    return { allowed: false, reason: `Not in the shell allow list: ${denied}` };
  }
  const needsApproval = parts.some((part) => matchesAny(policy.requireApproval, part));
  if (needsApproval && !approved.has(command.trim())) {
    return {
      allowed: false,
      reason: 'This command needs approval. Call request_approval with this exact command, then run it again.',
    };
  }
  return { allowed: true };
}

/**
 * @param {ShellPolicy} policy
 * @param {Set<string>} approved
 * @returns {import('@anthropic-ai/claude-agent-sdk').HookCallback}
 */
export function createShellGuard(policy, approved) {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const command = /** @type {{ command?: unknown } | undefined} */ (input.tool_input)?.command;
    const result =
      typeof command === 'string'
        ? checkCommand(policy, approved, command)
        : { allowed: false, reason: 'Missing command.' };
    if (result.allowed) return {};
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: result.reason,
      },
    };
  };
}
