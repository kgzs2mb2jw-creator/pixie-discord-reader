import { compareIds, errorResult, fail, id, snowflakeAt } from './core.mjs';
import { chooseSources, discover } from './sources.mjs';
import { normalize } from './records.mjs';

export async function collectSource(api, store, runId, source, spec) {
  const guild = spec.guildId;
  const previous = store.checkpoint(guild, source.id);
  if (spec.incremental && previous !== undefined && spec.end < previous) fail('CHECKPOINT_GAP', 'Requested incremental end precedes the saved checkpoint; use collect for an ad-hoc historical interval.');
  const start = spec.incremental ? (previous === undefined ? spec.start : Math.max(spec.start, previous - spec.overlapMs)) : spec.start;
  if (previous !== undefined && spec.incremental && spec.start > previous) fail('CHECKPOINT_GAP', 'Initial start is newer than existing checkpoint.');
  const upperCursor = spec.beforeId ?? snowflakeAt(spec.end);
  store.initRange(runId, source.id, start, spec.end, upperCursor);
  let state = store.range(runId, source.id);
  if (state.status === 'complete') return;
  while (true) {
    api.budget?.check();
    const page = await api.history(source.id, { limit: 100, before: state.cursor });
    if (!Array.isArray(page) || page.length > 100) fail('BAD_RESPONSE', 'Invalid history page.');
    let last = state.cursor; const seen = new Set();
    for (const message of page) {
      id(message.id);
      if (message.channel_id !== source.id || (message.guild_id && message.guild_id !== guild)) fail('BAD_RESPONSE', 'History page contained a message from another source.');
      if (seen.has(message.id) || compareIds(message.id, last) >= 0) fail('CURSOR_STALLED', 'History response is unordered, duplicated or outside the cursor.');
      if (!Number.isFinite(Date.parse(message.timestamp))) fail('BAD_RESPONSE', 'Invalid history timestamp.');
      seen.add(message.id); last = message.id;
    }
    const records = page.filter(m => {
      const t = Date.parse(m.timestamp);
      return t >= state.lower_bound && t < spec.end && (!spec.afterId || compareIds(m.id, spec.afterId) > 0);
    }).map(m => normalize(m, source, guild, undefined, { preserveRaw: spec.preserveRawMessages === true }));
    // Page content + cursor commit together. Replayed pages are harmless upserts.
    store.savePage(runId, source.id, records, last, page.length, spec.incremental ? (spec.deltaStarts?.[source.id] ?? previous ?? spec.start) : state.lower_bound);
    const exhausted = !page.length || page.some(m => Date.parse(m.timestamp) < state.lower_bound || (spec.afterId && compareIds(m.id, spec.afterId) <= 0));
    if (exhausted) {
      store.completeRange(runId, source.id); return;
    }
    state = store.range(runId, source.id);
  }
}
export async function collect(api, store, config, request, { ticketSnapshot, inventory, runId, now = Date.now } = {}) {
  let prior;
  if (runId) { prior = store.run(runId); if (prior.spec.guildId !== config.guildId) fail('WRONG_SERVER', 'Run belongs to another server.'); }
  const spec = prior?.spec ?? { ...request, guildId: config.guildId, overlapMs: 60_000, ...(config.preserveRawMessages === true ? { preserveRawMessages: true } : {}) };
  if (!Number.isSafeInteger(spec.start) || !Number.isSafeInteger(spec.end) || spec.start >= spec.end || spec.end > now()) fail('INVALID_RANGE', 'Invalid frozen collection interval.');
  if (spec.incremental && (spec.afterId || spec.beforeId)) fail('INVALID_RANGE', 'ID-bounded ad-hoc requests cannot advance continuous checkpoints.');
  const current = inventory ?? await discover(api, config, { ticketSnapshot, now });
  store.recordInventory(current);
  if (!prior && spec.incremental) spec.deltaStarts = Object.fromEntries(current.sources.map(s => [s.id, store.checkpoint(config.guildId, s.id) ?? spec.start]));
  runId ??= store.createRun(spec, current);
  const union = new Map(current.sources.map(s => [s.id, s]));
  for (const old of prior?.inventory.sources ?? []) if (!union.has(old.id)) union.set(old.id, { ...old, selection: 'inaccessible' });
  const selected = chooseSources({ sources: [...union.values()] }, spec.sources);
  const report = { schemaVersion: 1, runId, guildId: config.guildId, start: new Date(spec.start).toISOString(), end: new Date(spec.end).toISOString(),
    status: 'partial', mode: spec.incremental ? 'incremental' : 'window', sources: [], unavailableSources: current.unavailableSources ?? [], issues: [...current.issues], requests: 0,
    limitation: 'Retrievable bot-authorized history as observed; not atomic, not zero-loss. Deleted/transient/unavailable content may be absent.' };
  for (const source of selected) {
    if (source.selection === 'excluded') { report.sources.push({ sourceId: source.id, status: 'intentionally-excluded', ticketState: source.ticketState }); continue; }
    if (source.selection !== 'included') { report.sources.push({ sourceId: source.id, status: source.selection ?? 'inaccessible' }); continue; }
    try {
      await collectSource(api, store, runId, source, spec);
      const r = store.range(runId, source.id); const count = store.db.prepare('SELECT count(*) n FROM run_items WHERE run=? AND source=?').get(runId, source.id).n;
      report.sources.push({ sourceId: source.id, status: count ? 'complete-with-records' : 'complete-empty', messages: count, pages: r.pages, fetched: r.fetched, cursor: r.cursor,
        actualStart: new Date(r.lower_bound).toISOString(), deltaStart: new Date(spec.incremental ? (spec.deltaStarts?.[source.id] ?? spec.start) : r.lower_bound).toISOString(), end: new Date(r.upper_bound).toISOString() });
    } catch (e) {
      const error = errorResult(e);
      if (store.range(runId, source.id)) store.rangeError(runId, source.id, error);
      report.sources.push({ sourceId: source.id, status: 'partial', error });
      if (['INVALID_TOKEN', 'BUDGET_EXHAUSTED', 'RATE_LIMIT_PAUSE', 'CANCELLED', 'DISK_SPACE', 'INTERNAL_ERROR'].includes(error.code)) {
        for (const pending of selected.slice(selected.indexOf(source) + 1)) report.sources.push({ sourceId: pending.id, status: pending.selection === 'excluded' ? 'intentionally-excluded' : 'not-checked' }); break;
      }
    }
  }
  let endVerified = false; const changed = new Set();
  // A second source observation catches newly visible/removed sources, not a fictitious atomic snapshot.
  try {
    const endInventory = await discover(api, config, { ticketSnapshot, now });
    store.recordInventory(endInventory);
    const relevant = list => list.filter(s => !spec.sources?.length || spec.sources.includes(s.id));
    const key = s => JSON.stringify([s.id, s.selection, s.ticketState, s.parent_id, s.access?.bits]);
    const before = new Map(relevant(current.sources).map(s => [s.id, key(s)])), after = new Map(relevant(endInventory.sources).map(s => [s.id, key(s)]));
    for (const sourceId of new Set([...before.keys(), ...after.keys()])) if (before.get(sourceId) !== after.get(sourceId)) changed.add(sourceId);
    endVerified = true;
    if (changed.size) report.issues.push({ code: 'INVENTORY_CHANGED', message: 'Source/access/ticket scope changed during collection; reconcile/resume.' });
    report.issues.push(...endInventory.issues);
  } catch (e) { report.issues.push({ area: 'end-discovery', ...errorResult(e) }); }
  for (const sourceId of changed) {
    if (store.range(runId, sourceId)) {
      const error = { code: 'SOURCE_CHANGED', message: 'Recollect this frozen source interval after access/state stabilizes.' };
      store.resetRange(runId, sourceId, spec.beforeId ?? snowflakeAt(spec.end), error);
      const entry = report.sources.find(s => s.sourceId === sourceId); if (entry) { entry.status = 'partial'; entry.error = error; }
    }
  }
  if (spec.incremental && endVerified) for (const source of report.sources.filter(s => s.status.startsWith('complete'))) {
    try { store.promoteCheckpoint(runId, source.sourceId, { guild: config.guildId, boundary: spec.end, initialStart: spec.start }); }
    catch (e) { source.status = 'partial'; source.error = errorResult(e); }
  }
  report.status = !report.issues.length && report.sources.every(s => s.status.startsWith('complete') || s.status === 'intentionally-excluded') ? 'complete' : 'partial';
  report.requests = api.httpRequests ?? null; report.restAttempts = api.budget?.requests ?? null; report.finishedAt = new Date(now()).toISOString();
  store.setRunStatus(runId, report.status); store.saveReport(runId, report); return report;
}
export async function readMessage(api, store, config, inventory, channel, message, { context = 0 } = {}) {
  const source = inventory.sources.find(s => s.id === id(channel));
  if (!source || source.selection !== 'included') fail('SOURCE_INACCESSIBLE', 'Source is outside the approved readable scope.');
  if (!Number.isSafeInteger(context) || context < 0 || context > 49) fail('INVALID_CONTEXT', 'Context must be 0–49 per side.');
  const raw = await api.message(channel, id(message)); const record = normalize(raw, source, config.guildId, undefined, { preserveRaw: config.preserveRawMessages === true });
  if (raw.id !== message) fail('BAD_RESPONSE', 'Discord returned a different message ID than requested.');
  const out = [{ kind: 'requested', record }];
  if (context) {
    const page = await api.history(channel, { around: message, limit: context * 2 + 1 });
    for (const item of page) if (item.id !== message) out.push({ kind: 'context', record: normalize(item, source, config.guildId, undefined, { preserveRaw: config.preserveRawMessages === true }) });
  }
  store.transaction(() => store.putRecords(out.map(r => r.record)));
  return { status: 'complete', operation: 'direct-read', scope: 'Requested message plus bounded context only, not exhaustive history.', records: out };
}
