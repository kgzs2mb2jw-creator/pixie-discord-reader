import { fail } from './core.mjs';
import { normalize } from './records.mjs';
import { localSearch } from './output.mjs';
import { snowflakeAt } from './core.mjs';

export async function search(api, store, config, inventory, options) {
  const { query, start, end, sources, limit = 100, backend = 'auto' } = options;
  if (!['auto', 'local', 'native'].includes(backend)) fail('INVALID_QUERY', 'Unknown search backend.');
  const selected = inventory.sources.filter(s => s.selection === 'included' && (!sources?.length || sources.includes(s.id)));
  if (!selected.length) fail('NO_SOURCES', 'No approved source is selected.');
  const ids = selected.map(s => s.id), byId = new Map(selected.map(s => [s.id, s]));
  const fallback = reason => ({ ...localSearch(store, { guild: config.guildId, start, end, sources: ids, query, limit }), fallbackReason: reason });
  if (backend === 'local') return fallback('Requested local snapshot search.');
  if (ids.length > 500) { if (backend === 'auto') return fallback('Native channel-filter limit exceeded.'); fail('INVALID_QUERY', 'Native search supports at most 500 selected sources.'); }
  if (typeof query !== 'string' || !query.length || query.length > 1024 || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000) fail('INVALID_QUERY', 'Invalid search query/limit.');
  const records = [], seen = new Set(); let offset = 0, pages = 0, advertisedTotal;
  try {
    while (offset <= 9975 && records.length < limit) {
      const page = await api.search({ content: query, channel_id: ids, limit: 25, offset, min_id: (BigInt(snowflakeAt(start)) - 1n).toString(), max_id: snowflakeAt(end), sort_by: 'timestamp', sort_order: 'asc' });
      if (page.code === 110000) { await api.budget.wait(Math.max(250, Number(page.retry_after) * 1000)); continue; }
      if (!Array.isArray(page.messages)) fail('BAD_RESPONSE', 'Native search did not return a result array.');
      pages++; advertisedTotal = page.total_results;
      for (const group of page.messages) for (const m of group) {
        if (m.hit === false || !byId.has(m.channel_id) || seen.has(m.id) || Date.parse(m.timestamp) < start || Date.parse(m.timestamp) >= end) continue;
        seen.add(m.id); if (records.length < limit) records.push(normalize(m, byId.get(m.channel_id), config.guildId));
      }
      offset += 25;
      if (Number.isFinite(advertisedTotal) && offset >= advertisedTotal) break;
      if (!page.messages.length) break;
    }
    store.transaction(() => store.putRecords(records));
    return { status: 'search-results-not-exhaustive', backend: 'native', pages, returned: records.length, advertisedTotal, offset, limitReached: records.length >= limit,
      reactionsAvailable: false, coverage: 'Discord indexed search results, not exhaustive history; totals/indexing can change. Direct-read messages to refresh reactions/current evidence.', records };
  } catch (e) {
    if (backend === 'auto' && ['SOURCE_INACCESSIBLE', 'DISCORD_REQUEST_FAILED', 'BAD_RESPONSE'].includes(e.code)) return fallback(e.code);
    throw e;
  }
}
