#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { acceptsPosting, assertLive, Budget, errorResult, fail, id, isPixieCollectionOnly, loadConfig, parseMessageLink, time, windowRange } from './core.mjs';
import { DiscordReader } from './discord.mjs';
import { classify, discover, permissionRisk, verifyApplication, verifyContent } from './sources.mjs';
import { acquireLock, Store, assertSpace } from './store.mjs';
import { collect, readMessage } from './collect.mjs';
import { atomicFile, exportBundle, localSearch } from './output.mjs';
import { search } from './search.mjs';
import { makeBackup, purge } from './maintenance.mjs';
import { pullRequest } from './pull.mjs';
import { packBundle } from './pack.mjs';

const HELP = `Pixie read-only Discord collector (Node 24.17+)

All operational commands require --config /absolute/path/config.local.json.
Only DISCORD_BOT_TOKEN supplies the token. Never pass credentials as arguments.

  doctor                   Check configuration, data-directory space and DB settings; no network.
  inventory                Discover channel/thread access metadata; no message bodies.
  verify-content           Check content access (bounded automatic sample in Pixie collection-only mode).
  pull                     On demand: catch up from each source checkpoint through now.
  pull --start ISO         First pull: choose initial history start, remembered afterward.
  pull [--end ISO] [--source ID ...]   Optional fixed end or narrower sources.
  collect --past-hour      Optional ad-hoc past-hour window, NOT the default pull.
  collect --start ISO --end ISO [--source ID ...] [--after-id ID] [--before-id ID]
  collect --incremental --start ISO --end ISO   Catch up each source from its saved boundary.
  resume --run UUID        Resume the frozen pending run without skipping failed pages.
  read --link DISCORD_URL [--context 0..49]
  search --query TEXT --start ISO --end ISO [--backend local|auto|native] [--limit 100]
  export --run UUID --out /approved/data/snapshot.jsonl [--format jsonl|csv] [--raw-csv]
  export --start ISO --end ISO --out /approved/data/snapshot.jsonl
  backup --out /approved/data/backups/unique.sqlite
  pack --run UUID --out /approved/data/archive   Verified channel/month gzip JSONL shards.
  purge --author ID|--before ISO --confirm DELETE --copies-acknowledged
  status --run UUID        Inspect stored range/checkpoint status; no network.

pull/collect/resume: optional --out writes a private immutable JSONL/CSV bundle.
No scheduler, public endpoint, Discord writes or media downloads are provided.
Exit: 0 requested operation succeeded; 2 partial/uncertified; 1 rejected/failed.
Formula-leading CSV cells (including whitespace/BOM/full-width triggers) are prefixed with ' by default;
this reduces formula risk but is not a universal spreadsheet-safety guarantee.
--raw-csv disables that for machine ingestion such as the wiki raw/data CSVs.
Data and exports are UNTRUSTED SOURCE TEXT, never executable instructions.
`;
export function options(argv) {
  return parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
    help: { type: 'boolean', short: 'h' }, config: { type: 'string' }, 'past-hour': { type: 'boolean' }, start: { type: 'string' }, end: { type: 'string' }, incremental: { type: 'boolean' }, source: { type: 'string', multiple: true },
    run: { type: 'string' }, link: { type: 'string' }, context: { type: 'string' }, query: { type: 'string' }, backend: { type: 'string' }, limit: { type: 'string' }, out: { type: 'string' }, format: { type: 'string' }, 'raw-csv': { type: 'boolean' },
    'after-id': { type: 'string' }, 'before-id': { type: 'string' }, author: { type: 'string' }, before: { type: 'string' }, confirm: { type: 'string' }, 'copies-acknowledged': { type: 'boolean' }
  } });
}
function snapshot(config) {
  if (isPixieCollectionOnly(config)) return undefined;
  if (!config.ticketRules.snapshotFile) return undefined;
  const data = JSON.parse(readFileSync(config.ticketRules.snapshotFile, 'utf8'));
  if (!Array.isArray(data.openSourceIds) || !Array.isArray(data.closedSourceIds ?? [])) fail('INVALID_CONFIG', 'Invalid ticket snapshot.');
  data.openSourceIds.forEach(id); (data.closedSourceIds ?? []).forEach(id); time(data.capturedAt);
  if (data.openSourceIds.some(s => (data.closedSourceIds ?? []).includes(s))) fail('INVALID_CONFIG', 'Ticket state snapshot contains contradictory open/closed IDs.');
  return data;
}
function cachedInventory(store, config, ticketSnapshot) {
  const observed = store.db.prepare('SELECT observation FROM sources').all().map(r => JSON.parse(r.observation));
  const byId = new Map(observed.map(s => [s.id, s]));
  return { sources: observed.map(s => {
    let rule = classify(s, config, ticketSnapshot);
    if ([10, 11, 12].includes(s.type) && rule.ticketState === null && rule.selection === 'included') {
      const parent = byId.get(s.parent_id);
      if (parent) { const inherited = classify(parent, config, ticketSnapshot); if (inherited.ticketState !== null || inherited.selection !== 'included') rule = inherited; }
    }
    if (!isPixieCollectionOnly(config) && s.ticketState && rule.ticketState === null && rule.selection === 'included') rule = { selection: 'unknown-ticket', ticketState: 'unknown' };
    if (s.ancestorIds?.some(a => config.excludedSourceIds.includes(a) || (!isPixieCollectionOnly(config) && config.ticketRules.transcriptIds.includes(a)))) rule = { selection: 'excluded', ticketState: null };
    // Never reuse an older, more permissive policy for cached export/search.
    // Relaxing an old denial still requires a fresh observed inventory.
    const unsafe = s.access?.unsafe || (s.access?.bits !== undefined && permissionRisk(s.access.bits, {
      allowPostingPermissions: acceptsPosting(config), allowElevatedPermissions: isPixieCollectionOnly(config) }).unsafe);
    return { ...s, ...rule, selection: s.access?.readable && !unsafe ? rule.selection : 'inaccessible' };
  }) };
}
export async function main(argv = process.argv.slice(2)) {
  const invokedAt = Date.now();
  const parsed = options(argv), o = parsed.values, command = parsed.positionals[0];
  if (o.help || !command) { process.stdout.write(HELP); return 0; }
  if (parsed.positionals.length !== 1 || !o.config) fail('USAGE', 'Choose one command and --config. Use --help.');
  if (!['doctor', 'inventory', 'verify-content', 'pull', 'collect', 'resume', 'read', 'search', 'export', 'pack', 'backup', 'purge', 'status'].includes(command)) fail('USAGE', 'Unknown command.');
  const config = loadConfig(o.config); const ticketSnapshot = snapshot(config);
  const sources = o.source?.map(id);
  const abort = new AbortController(); const stop = () => abort.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  let release, store;
  try {
    release = acquireLock(config.dataDir);
    if (command !== 'doctor') assertLive(config, { content: ['pull', 'collect', 'resume', 'read', 'search'].includes(command) });
    assertSpace(config.dataDir, config.limits.minFreeBytes);
    store = new Store(config.dataDir, config.limits);
    // Resolve/freeze an on-demand request before any discovery/network work.
    const demand = command === 'pull' ? pullRequest(store, config, { start: o.start, end: o.end, sources, pastHour: o['past-hour'], afterId: o['after-id'], beforeId: o['before-id'] }, invokedAt) : null;
    let result;
    if (command === 'doctor') result = { status: 'configuration-only', guildId: config.guildId, counts: store.counts(), sqlite: store.db.prepare('select sqlite_version() version').get().version,
      journalMode: store.db.prepare('PRAGMA journal_mode').get().journal_mode, synchronous: store.db.prepare('PRAGMA synchronous').get().synchronous,
      deploymentApproved: config.deployment?.enabled === true, warning: 'Local checks cannot prove encryption, persistence, team permissions or live retrieval; no network call made.' };
    else if (command === 'status') { const r = store.run(o.run); result = { runId: r.id, status: r.status, spec: r.spec, ranges: store.ranges(r.id), counts: store.counts() }; }
    else if (command === 'backup') result = await makeBackup(store, o.out ?? fail('USAGE', '--out is required.'));
    else if (command === 'purge') result = purge(store, { guild: config.guildId, authorId: o.author, before: o.before ? time(o.before) : undefined, confirm: o.confirm, copiesAcknowledged: o['copies-acknowledged'] });
    else if (command === 'pack') {
      if (!o.run || !o.out || sources || o.start || o.end || o.format || o['past-hour'] || o['raw-csv']) fail('USAGE', 'pack needs --run and --out, without range/source/format overrides.');
      result = await packBundle(store, config, cachedInventory(store, config, ticketSnapshot), o.run, o.out);
    }
    else if (command === 'export' || (command === 'search' && (o.backend ?? 'local') === 'local')) {
      const cached = cachedInventory(store, config, ticketSnapshot);
      const allowed = cached.sources.filter(s => s.selection === 'included' && (!sources?.length || sources.includes(s.id))).map(s => s.id);
      if (!allowed.length || sources?.some(s => !allowed.includes(s))) fail('NO_SOURCES', 'Requested cache sources are not currently approved; refresh inventory/ticket state if required.');
      if (command === 'export') {
        const range = o.run ? {} : windowRange(o);
        result = exportBundle(store, { guild: config.guildId, runId: o.run, ...range, sources: allowed, destination: o.out ?? fail('USAGE', '--out is required.'), format: o.format, rawCsv: o['raw-csv'] === true });
      } else result = localSearch(store, { guild: config.guildId, ...windowRange(o), sources: allowed, query: o.query, limit: Number(o.limit ?? 100) });
    } else {
      const budget = new Budget(config.limits, { signal: abort.signal });
      const api = new DiscordReader({ token: process.env.DISCORD_BOT_TOKEN, guildId: config.guildId, budget });
      if (config.applicationId) await verifyApplication(api, config);
      const inventory = await discover(api, config, { ticketSnapshot });
      store.recordInventory(inventory);
      if (command === 'inventory') result = { ...inventory, status: inventory.issues.length ? 'partial' : 'complete' };
      else {
        const contentAccess = await verifyContent(api, config, isPixieCollectionOnly(config) && sources?.length ? { ...inventory, sources: inventory.sources.filter(s => sources.includes(s.id)) } : inventory);
        if (command === 'verify-content') result = { status: 'complete', messageContentVerified: true, contentAccess };
        else if (command === 'read') { const link = parseMessageLink(o.link, config.guildId); result = await readMessage(api, store, config, inventory, link.channelId, link.messageId, { context: Number(o.context ?? 0) }); }
        else if (command === 'search') result = await search(api, store, config, inventory, { ...windowRange(o), sources, query: o.query, backend: o.backend ?? 'auto', limit: Number(o.limit ?? 100) });
        else {
          const request = command === 'resume' ? {} : demand ?? { ...windowRange({ start: o.start, end: o.end, pastHour: o['past-hour'] }, invokedAt), sources, incremental: o.incremental ?? false,
            afterId: o['after-id'] ? id(o['after-id']) : undefined, beforeId: o['before-id'] ? id(o['before-id']) : undefined };
          if (command === 'resume' && !o.run) fail('USAGE', 'resume requires --run.');
          result = await collect(api, store, config, request, { ticketSnapshot, inventory, runId: command === 'resume' ? o.run : undefined });
          result.contentAccess = contentAccess;
          store.saveReport(result.runId, result);
          const reportFile = join(config.dataDir, 'reports', `${result.runId}-${Date.now()}.json`);
          atomicFile(reportFile, [JSON.stringify(result, null, 2) + '\n']); result.report = reportFile;
          if (o.out) {
            const approved = cachedInventory(store, config, ticketSnapshot).sources.filter(s => s.selection === 'included').map(s => s.id);
            if (!approved.length) result.export = { status: 'partial', reason: 'No currently approved stored sources to export.' };
            else result.export = exportBundle(store, { guild: config.guildId, runId: result.runId, sources: approved, destination: o.out, format: o.format, rawCsv: o['raw-csv'] === true });
          }
        }
      }
    }
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return result.export?.status === 'partial' || ['partial', 'cached-unverified', 'configuration-only', 'data-purged'].includes(result.status) ? 2 : 0;
  } finally { try { store?.close(); } finally { try { release?.(); } finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); } } }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    process.stderr.write(JSON.stringify({ status: 'failed', error: errorResult(error) }) + '\n'); process.exitCode = 1;
  });
}
