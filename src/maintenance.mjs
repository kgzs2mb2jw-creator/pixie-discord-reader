import { DatabaseSync } from 'node:sqlite';
import { fail, id } from './core.mjs';
import { safeOutput } from './output.mjs';

export async function makeBackup(store, destination) {
  const target = safeOutput(destination, store.dir); await store.backupTo(target);
  const verification = verifyDatabase(target); return { status: 'complete', operation: 'backup', path: target, ...verification, warning: 'Encryption is supplied by the verified storage volume, not by SQLite itself. Keep deletion/expiry rules for backup copies.' };
}
export function verifyDatabase(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const result = db.prepare('PRAGMA integrity_check').all();
    if (result.some(r => r.integrity_check !== 'ok')) fail('BACKUP_INVALID', 'Database integrity check failed.');
    if (db.prepare('PRAGMA user_version').get().user_version !== 1) fail('SCHEMA_VERSION', 'Unsupported backup schema.');
    return { integrity: 'ok', messages: db.prepare('SELECT count(*) n FROM messages').get().n, checkpoints: db.prepare('SELECT count(*) n FROM checkpoints').get().n };
  } finally { db.close(); }
}
export function purge(store, { guild, authorId, before, confirm, copiesAcknowledged = false }) {
  if (confirm !== 'DELETE' || !copiesAcknowledged) fail('CONFIRMATION_REQUIRED', 'Explicit DELETE and export/backup deletion acknowledgement required.');
  if (!authorId && !Number.isSafeInteger(before)) fail('INVALID_PURGE', 'Select an author ID or creation-time cutoff.');
  if (authorId) id(authorId);
  let clause = 'guild=?'; const values = [guild];
  if (authorId) { clause += ' AND author=?'; values.push(authorId); }
  if (before !== undefined) { clause += ' AND created<?'; values.push(before); }
  const count = store.transaction(() => {
    store.db.prepare(`DELETE FROM run_items WHERE EXISTS(SELECT 1 FROM messages m WHERE m.source=run_items.source AND m.id=run_items.id AND ${clause.replaceAll('guild', 'm.guild').replaceAll('author', 'm.author').replaceAll('created', 'm.created')})`).run(...values);
    const n = store.db.prepare(`DELETE FROM messages WHERE ${clause}`).run(...values).changes;
    // Earlier run coverage cannot certify a dataset after an intentional purge.
    store.db.prepare("UPDATE runs SET status='data-purged' WHERE json_extract(spec,'$.guildId')=?").run(guild); return n;
  });
  // Encrypted volume + checkpoint/truncation prevents relying on a plaintext freelist.
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  return { status: 'complete', operation: 'purge', deleted: count, copies: 'Operator must delete affected exports/backups and prevent restoration of deleted data; this command cannot certify external copies.' };
}
