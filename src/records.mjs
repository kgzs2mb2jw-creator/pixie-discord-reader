import { fail, id, messageLink } from './core.mjs';
export function normalize(message, source, guildId, fetchedAt = new Date().toISOString(), { preserveRaw = false } = {}) {
  if (message.channel_id !== source.id || (message.guild_id && message.guild_id !== guildId)) fail('BAD_RESPONSE', 'Message source identity mismatch.');
  id(message.id); id(message.author?.id);
  if (typeof message.content !== 'string' || !Number.isFinite(Date.parse(message.timestamp))) fail('BAD_RESPONSE', 'Invalid message text/timestamp.');
  const m = {};
  for (const key of ['id', 'channel_id', 'content', 'timestamp', 'edited_timestamp', 'type', 'flags', 'pinned', 'webhook_id', 'application_id', 'embeds', 'components', 'attachments', 'reactions', 'message_reference', 'sticker_items', 'poll']) if (message[key] !== undefined) m[key] = message[key];
  m.author = Object.fromEntries(['id', 'username', 'global_name', 'bot', 'system'].filter(k => message.author[k] !== undefined).map(k => [k, message.author[k]]));
  // References remain references: never recursively leak an unapproved source's body.
  m.mentions = (message.mentions ?? []).map(u => ({ id: id(u.id) }));
  let storedMessage = m;
  let omittedReferenceBody = false, omittedMessageSnapshots = Array.isArray(message.message_snapshots) && message.message_snapshots.length > 0;
  if (preserveRaw) {
    storedMessage = structuredClone(message);
    // Cross-channel quoted bodies are not independently approved by this fetch.
    // Validate every nested quote, not only the first quoted message. Forwarded
    // snapshots lack enough scope/access proof here, so keep their IDs only.
    let current = storedMessage;
    while (current) {
      if (current.message_snapshots !== undefined) { delete current.message_snapshots; omittedMessageSnapshots = true; }
      const reference = current.referenced_message;
      if (reference && (reference.channel_id !== source.id || (reference.guild_id && reference.guild_id !== guildId))) {
        delete current.referenced_message; omittedReferenceBody = true; break;
      }
      current = reference;
    }
  }
  return { ...(preserveRaw ? { rawMessagePreserved: true } : {}), ...(omittedReferenceBody ? { omittedReferenceBody: true } : {}), ...(omittedMessageSnapshots ? { omittedMessageSnapshots: true } : {}), schemaVersion: 1, guildId, sourceId: source.id, sourceName: source.name ?? null, parentId: source.parent_id ?? null,
    ticketState: source.ticketState, ticketStateBasis: source.stateBasis ?? null, ticketStateObservedAt: source.stateObservedAt ?? fetchedAt,
    fetchedAt, sourceUrl: messageLink(guildId, source.id, message.id), untrustedContent: true, message: storedMessage };
}
export function searchable(record) {
  const chunks = [record.message.content];
  const walk = value => {
    if (!value || typeof value !== 'object') return;
    for (const [key, v] of Object.entries(value)) {
      if (['title', 'description', 'name', 'value', 'content', 'label', 'text'].includes(key) && typeof v === 'string') chunks.push(v);
      else if (typeof v === 'object') walk(v);
    }
  };
  walk(record.message.embeds); walk(record.message.components); walk(record.message.poll);
  return chunks.join('\n');
}
