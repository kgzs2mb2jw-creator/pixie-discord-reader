// Portable counterpart of Trueo's proven offline archive step. No credentials,
// network, publication to SOV, or extra lock: the CLI owns its store/lock.
import { createReadStream, createWriteStream, mkdirSync, openSync, closeSync, fsyncSync, linkSync, unlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createGzip, createGunzip } from 'node:zlib';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { assertLive, fail, id, uuid } from './core.mjs';
import { assertSpace } from './store.mjs';
import { atomicFile, safeOutput } from './output.mjs';

function syncFile(path) {
  const fd = openSync(path, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); }
}
export async function packBundle(store, config, inventory, runId, destination) {
  assertLive(config, { content: true });
  const run = store.run(runId), report = store.report(runId);
  if (run.spec.guildId !== config.guildId || report?.guildId !== config.guildId) fail('WRONG_SERVER', 'Archive run belongs to another server.');
  if (run.status !== 'complete' || report?.status !== 'complete') fail('INCOMPLETE_RUN', 'Finish or resume collection before packing.');
  if (run.spec.preserveRawMessages !== true) fail('RAW_FIDELITY', 'Choose a run collected with preserveRawMessages enabled.');
  const allowed = new Map(inventory.sources.filter(s => s.selection === 'included' && s.access?.readable && !s.access?.unsafe).map(s => [s.id, s]));
  const sources = report.sources.filter(s => s.status.startsWith('complete')).map(s => {
    if (!allowed.has(s.sourceId)) fail('NO_SOURCES', 'A completed run source is no longer approved by the current cached policy.');
    return allowed.get(s.sourceId);
  });
  const target = safeOutput(destination, store.dir), pending = new Set();
  const manifest = { schemaVersion: 1, operation: 'compressed-raw-export', status: 'complete',
    guildId: config.guildId, applicationId: config.applicationId, runId,
    start: new Date(run.spec.start).toISOString(), end: new Date(run.spec.end).toISOString(),
    exportedAt: new Date().toISOString(), format: 'jsonl.gz', partitionTimezone: 'UTC', untrustedContent: true,
    mediaDownloaded: false, coverage: report, sourceAccess: 'Cached observations re-evaluated under current policy; no live access check.',
    observation: 'Current stored versions of run member IDs, not immutable original fetch versions. Manifest publication is the bundle completion marker.',
    sources: sources.map(s => ({ id: s.id, name: s.name, type: s.type, parentId: s.parent_id })),
    files: [], messages: 0, uncompressedBytes: 0, compressedBytes: 0, omittedCrossChannelReferenceBodies: 0, omittedMessageSnapshots: 0 };
  // Exclusive directory: a failed run may leave verified shards but never a
  // complete manifest. Use a new output path; never append to an old archive.
  mkdirSync(target, { mode: 0o700 });
  store.db.exec('BEGIN');
  try {
    for (const source of sources) {
      id(source.id);
      for (let lo = run.spec.start; lo < run.spec.end;) {
        const date = new Date(lo), month = date.toISOString().slice(0, 7);
        const hi = Math.min(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1), run.spec.end);
        const expected = store.db.prepare(`SELECT count(*) n FROM messages m WHERE guild=? AND source=? AND created>=? AND created<?
          AND EXISTS(SELECT 1 FROM run_items r WHERE r.run=? AND r.source=m.source AND r.id=m.id)`).get(config.guildId, source.id, lo, hi, runId).n;
        if (expected) {
          assertSpace(store.dir, store.minFreeBytes);
          const folder = join(target, source.id); mkdirSync(folder, { recursive: true, mode: 0o700 });
          const file = join(folder, `${month}.jsonl.gz`), temporary = `${file}.${uuid()}.tmp`; pending.add(temporary);
          let count = 0, bytes = 0, oldest = null, newest = null, omitted = 0, snapshots = 0;
          const rawHash = createHash('sha256');
          function* lines() {
            for (const record of store.records({ guild: config.guildId, start: lo, end: hi, sources: [source.id], run: runId })) {
              if (record.rawMessagePreserved !== true) fail('RAW_FIDELITY', 'A current stored record lacks raw preservation; recollect before packing.');
              if (record.omittedReferenceBody) omitted++;
              if (record.omittedMessageSnapshots) snapshots++;
              const line = Buffer.from(JSON.stringify(record) + '\n'); rawHash.update(line); bytes += line.length; count++;
              oldest ??= record.message.timestamp; newest = record.message.timestamp; yield line;
            }
          }
          await pipeline(Readable.from(lines()), createGzip({ level: 6 }), createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
          const rawSha = rawHash.digest('hex'), check = createHash('sha256'); let readbackBytes = 0, readbackLines = 0;
          await pipeline(createReadStream(temporary), createGunzip(), new Writable({ write(chunk, _encoding, done) {
            check.update(chunk); readbackBytes += chunk.length; for (const c of chunk) if (c === 10) readbackLines++; done();
          } }));
          if (count !== expected || readbackLines !== count || readbackBytes !== bytes || check.digest('hex') !== rawSha) fail('EXPORT_INVALID', 'Compressed readback did not match source records.');
          const compressedHash = createHash('sha256');
          await pipeline(createReadStream(temporary), new Writable({ write(chunk, _encoding, done) { compressedHash.update(chunk); done(); } }));
          const compressedBytes = statSync(temporary).size; syncFile(temporary);
          linkSync(temporary, file); unlinkSync(temporary); pending.delete(temporary); syncFile(folder);
          manifest.files.push({ path: `${source.id}/${month}.jsonl.gz`, sourceId: source.id, month, messages: count,
            oldestTimestamp: oldest, newestTimestamp: newest, uncompressedBytes: bytes, compressedBytes,
            sha256: compressedHash.digest('hex'), uncompressedSha256: rawSha, verifiedGzipReadback: true });
          manifest.messages += count; manifest.uncompressedBytes += bytes; manifest.compressedBytes += compressedBytes;
          manifest.omittedCrossChannelReferenceBodies += omitted; manifest.omittedMessageSnapshots += snapshots;
        }
        lo = hi;
      }
    }
    const expectedTotal = store.db.prepare('SELECT count(*) n FROM run_items WHERE run=?').get(runId).n;
    if (manifest.messages !== expectedTotal) fail('EXPORT_INVALID', 'Archive does not contain every run member.');
    store.db.exec('COMMIT');
  } catch (error) { store.db.exec('ROLLBACK'); throw error; }
  finally { for (const path of pending) try { unlinkSync(path); } catch { /* pipeline failed before creation */ } }
  manifest.compressionRatio = manifest.uncompressedBytes ? manifest.compressedBytes / manifest.uncompressedBytes : 0;
  atomicFile(join(target, 'manifest.json'), [JSON.stringify(manifest, null, 2) + '\n']);
  return { status: 'complete', runId, messages: manifest.messages, files: manifest.files.length,
    compressedBytes: manifest.compressedBytes, uncompressedBytes: manifest.uncompressedBytes,
    output: target, manifest: join(target, 'manifest.json') };
}
