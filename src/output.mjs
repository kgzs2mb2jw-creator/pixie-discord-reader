import { openSync, closeSync, writeSync, fsyncSync, mkdirSync, linkSync, unlinkSync, existsSync, realpathSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { Budget, errorResult, fail, uuid, within } from './core.mjs';
import { searchable } from './records.mjs';

// OWASP CSV-injection guard: a cell starting with = + - @ TAB or CR is prefixed with ' so spreadsheets show text.
// rawCsv=true skips this for machine ingestion (e.g. the wiki's raw/data CSVs); RFC 4180 quoting always applies.
export const FORMULA_TRIGGER = /^[ \u00a0\ufeff]*[=+\-@\t\r\n＝＋－＠]/u;
export function csv(value, { raw = false } = {}) {
  let text = String(value ?? '');
  if (!raw && FORMULA_TRIGGER.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}
export function atomicFile(path, lines, { write = writeSync } = {}) {
  if (existsSync(path)) fail('OUTPUT_EXISTS', 'Output already exists; snapshots are never overwritten.');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${uuid()}.tmp`; const hash = createHash('sha256'); let fd;
  try {
    fd = openSync(tmp, 'wx', 0o600);
    for (const line of lines) {
      const b = Buffer.from(line, 'utf8'); let offset = 0;
      while (offset < b.length) {
        const n = write(fd, b, offset, b.length - offset);
        if (!Number.isInteger(n) || n <= 0 || n > b.length - offset) fail('OUTPUT_WRITE_STALLED', 'Output write did not make valid progress.');
        offset += n;
      }
      hash.update(b);
    }
    fsyncSync(fd); closeSync(fd); fd = undefined;
    // Hard-link publication is atomic and refuses to overwrite a concurrently-created file.
    linkSync(tmp, path); unlinkSync(tmp);
    const dir = openSync(dirname(path), 'r'); try { fsyncSync(dir); } finally { closeSync(dir); }
    return hash.digest('hex');
  } finally { if (fd !== undefined) closeSync(fd); try { unlinkSync(tmp); } catch { /* already published/removed */ } }
}
export function safeOutput(path, dataDir) {
  const absolute = resolve(path);
  // All raw exports/backups stay in the approved encrypted data tree.
  let parent = dirname(absolute);
  while (!existsSync(parent)) parent = dirname(parent);
  const actual = resolve(realpathSync(parent), relative(parent, absolute));
  if (!within(actual, realpathSync(dataDir))) fail('UNSAFE_STORAGE', 'Output must stay inside the approved data directory.');
  if (existsSync(absolute)) fail('OUTPUT_EXISTS', 'Output destination already exists.'); return absolute;
}
export function exportBundle(store, { guild, runId, start, end, sources, destination, format = 'jsonl', rawCsv = false, budget = new Budget() }) {
  if (!['jsonl', 'csv'].includes(format)) fail('INVALID_FORMAT', 'Choose jsonl or csv.');
  let run;
  if (runId) { run = store.run(runId); if (run.spec.guildId !== guild) fail('WRONG_SERVER', 'Export run belongs to another server.'); start ??= run.spec.start; end ??= run.spec.end; }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end) fail('INVALID_RANGE', 'Export needs an explicit bounded interval or run.');
  const output = safeOutput(destination, store.dir); if (existsSync(`${output}.manifest.json`)) fail('OUTPUT_EXISTS', 'Manifest already exists.');
  let count = 0, oldest = null, newest = null;
  const manifest = { schemaVersion: 1, operation: 'export', guildId: guild, runId: runId ?? null, start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    status: run?.status ?? 'cached-unverified', format, untrustedContent: true, observation: 'Current stored observations at export time, not original run-time versions. Fetch times are per record; this immutable file never changes.',
    selectedSourceIds: sources ?? null, request: run?.spec ?? null, collectionReport: run ? store.report(runId) : null,
    coverage: run ? store.ranges(runId).map(r => ({ sourceId: r.source, status: r.status, pages: r.pages, fetched: r.fetched })) : null,
    csvMode: format === 'csv' ? (rawCsv ? 'raw' : 'formula-neutralised') : undefined,
    csvWarning: format === 'csv' ? (rawCsv ? 'RAW CSV: formula-leading cells are NOT neutralised; for machine ingestion only, never open in a spreadsheet.' : 'Derived text-only CSV: formula-leading/whitespace/BOM/full-width triggers are prefixed with a single quote. No universal spreadsheet-safety guarantee, especially after save/reopen. Use JSONL or --raw-csv for exact machine ingestion.') : undefined };
  if (run && sources?.length) {
    const collected = store.db.prepare('SELECT DISTINCT source FROM run_items WHERE run=?').all(runId).map(r => r.source);
    if (collected.some(s => !sources.includes(s))) { manifest.status = 'partial'; manifest.selectionWarning = 'Current source selection omits records from the original run; original coverage is not whole-file coverage.'; }
  }
  function* lines() {
    if (format === 'csv') yield 'ID,Author,Author ID,Content,Timestamp\r\n';
    for (const record of store.records({ guild, start, end, sources, run: runId })) {
      budget.check(); count++; oldest ??= record.message.id; newest = record.message.id;
      yield format === 'jsonl' ? `${JSON.stringify(record)}\n` : `${[record.message.id, record.message.author.username ?? record.message.author.global_name ?? '', record.message.author.id, record.message.content, new Date(record.message.timestamp).toISOString()].map(v => csv(v, { raw: rawCsv })).join(',')}\r\n`;
    }
  }
  store.db.exec('BEGIN');
  try { manifest.sha256 = atomicFile(output, lines()); store.db.exec('COMMIT'); }
  catch (e) { store.db.exec('ROLLBACK'); throw e; }
  Object.assign(manifest, { records: count, oldestId: oldest, newestId: newest, exportedAt: new Date().toISOString() });
  try { atomicFile(`${output}.manifest.json`, [JSON.stringify(manifest, null, 2) + '\n']); }
  catch (e) { return { ...manifest, status: 'partial', output, manifestError: errorResult(e) }; }
  return { ...manifest, output, manifest: `${output}.manifest.json` };
}
export function localSearch(store, { guild, start, end, sources, query, limit = 100, maxScan = 100000, budget = new Budget() }) {
  if (typeof query !== 'string' || !query.length || query.length > 1024 || !Number.isSafeInteger(limit) || limit < 1 || limit > 10000) fail('INVALID_QUERY', 'Provide a literal query and a limit from 1 to 10000.');
  const needle = query.toLocaleLowerCase(); let scanned = 0, matched = 0, scanLimitReached = false, pause; const records = [];
  for (const record of store.records({ guild, start, end, sources })) {
    try { budget.check(); } catch (e) { pause = errorResult(e); break; }
    if (scanned >= maxScan) { scanLimitReached = true; break; }
    scanned++;
    if (searchable(record).toLocaleLowerCase().includes(needle)) { matched++; if (records.length < limit) records.push(record); }
  }
  return { status: pause || scanLimitReached ? 'partial' : 'cached-unverified', pause, scanLimitReached, backend: 'local', scanned, matched, returned: records.length, truncated: matched > records.length, start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    coverage: 'Only currently stored observations in the selected interval; not the whole server or proof of complete history.', records };
}
