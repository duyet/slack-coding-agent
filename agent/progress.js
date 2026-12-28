/**
 * Report tool progress as a Slack thread status, at most once per interval.
 * @param {Object} args
 * @param {(status: { status: string }) => Promise<unknown>} args.setStatus
 * @param {{ warn: (message: string) => void }} args.logger
 * @param {number} [args.intervalMs]
 * @param {() => number} [args.now]
 * @returns {(label: string) => void}
 */
export function createProgressReporter({ setStatus, logger, intervalMs = 3000, now = Date.now }) {
  let last = Number.NEGATIVE_INFINITY;
  return (label) => {
    const time = now();
    if (time - last < intervalMs) return;
    last = time;
    Promise.resolve()
      .then(() => setStatus({ status: label }))
      .catch((e) => logger.warn(`Could not set progress status: ${e}`));
  };
}
