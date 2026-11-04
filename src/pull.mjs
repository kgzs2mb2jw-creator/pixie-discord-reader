import { fail, time, windowRange } from './core.mjs';

/** Default operation: on-demand catch-up, with no rolling-hour lower bound. */
export function pullRequest(store, config, options = {}, now = Date.now()) {
  if (options.pastHour || options.afterId || options.beforeId) fail('INVALID_RANGE', 'pull is checkpoint-based; use collect for an explicit ad-hoc time/ID window.');
  const previousStart = store.initialStart(config.guildId);
  const start = options.start ? time(options.start) : previousStart ?? (config.initialBackfillStart ? time(config.initialBackfillStart) : undefined);
  if (start === undefined) fail('INITIAL_START_REQUIRED', 'First pull needs --start ISO or configured initialBackfillStart. Later pulls reuse it and catch up from each source checkpoint.');
  if (previousStart !== undefined && start > previousStart) fail('CHECKPOINT_GAP', 'Do not move the initial backfill start forward; pull reuses checkpoints without skipping older gaps.');
  if (previousStart !== undefined && start < previousStart) fail('BACKFILL_REQUIRES_COLLECT', 'An earlier --start does not backfill completed checkpoints. Use collect with an explicit historical interval instead.');
  const end = options.end ? time(options.end) : now;
  const range = windowRange({ start: new Date(start).toISOString(), end: new Date(end).toISOString() }, now);
  return { ...range, sources: options.sources, incremental: true, invocation: 'on-demand' };
}
