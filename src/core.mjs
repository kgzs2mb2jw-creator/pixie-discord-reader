import { readFileSync, realpathSync, existsSync, lstatSync } from 'node:fs';
import { resolve, isAbsolute, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

export class ReaderError extends Error {
  constructor(code, message, details = {}) { super(message); this.code = code; this.details = details; }
}
export function fail(code, message, details) { throw new ReaderError(code, message, details); }
export function id(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value) || BigInt(value) > (1n << 64n) - 1n) fail('INVALID_ID', 'IDs must be unsigned decimal snowflake strings.');
  return value;
}
export function compareIds(a, b) { return BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0; }
export function time(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value)) fail('INVALID_TIME', 'Use an ISO timestamp with an explicit timezone.');
  const n = Date.parse(value); if (!Number.isFinite(n)) fail('INVALID_TIME', 'Invalid timestamp.'); return n;
}
export function snowflakeAt(ms) {
  if (!Number.isSafeInteger(ms) || ms < 1420070400000) fail('INVALID_TIME', 'Time precedes Discord epoch.');
  return ((BigInt(ms) - 1420070400000n) << 22n).toString();
}
export function windowRange({ start, end, pastHour = false }, now = Date.now()) {
  if (pastHour && (start || end)) fail('INVALID_RANGE', 'Choose past-hour OR explicit start/end.');
  const hi = pastHour ? now : time(end); const lo = pastHour ? hi - 3_600_000 : time(start);
  if (lo >= hi || hi > now) fail('INVALID_RANGE', 'Require start < end <= now.');
  snowflakeAt(lo); return { start: lo, end: hi };
}
export const uuid = () => randomUUID();
export const PIXIE_COLLECTION_MODE = 'pixie-collection-only-v1';
export const PIXIE_APPLICATION_ID = '1561958581408899144';
export const PIXIE_GUILD_ID = '1483585682621337825';
export function isPixieCollectionOnly(config) {
  if (config.collectionMode === undefined) return false;
  if (config.collectionMode !== PIXIE_COLLECTION_MODE) fail('INVALID_CONFIG', 'Unknown collectionMode.');
  if (config.applicationId !== PIXIE_APPLICATION_ID || config.guildId !== PIXIE_GUILD_ID) fail('WRONG_TARGET', 'Pixie collection-only mode requires the exact Pixie application and production server.');
  return true;
}
export function acceptsPosting(config) {
  return config.allowPostingPermissions === true || (isPixieCollectionOnly(config) && config.allowPostingPermissions === undefined);
}
export function errorResult(error) {
  // Never serialize raw HTTP errors: they may contain request headers or source text.
  return error instanceof ReaderError ? { code: error.code, message: error.message, ...error.details } : { code: 'INTERNAL_ERROR', message: 'Operation failed; no completed checkpoint was advanced for the failed page.' };
}
function strings(v, name) {
  if (!Array.isArray(v)) fail('INVALID_CONFIG', `${name} must be an ID array.`);
  return [...new Set(v.map(id))];
}
function canonical(path) {
  const absolute = resolve(path); if (existsSync(absolute)) return realpathSync(absolute);
  const parent = resolve(absolute, '..'); return parent === absolute ? absolute : resolve(canonical(parent), relative(parent, absolute));
}
export function within(path, root) { const r = relative(root, path); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); }
export function loadConfig(path) {
  const config = validateConfig(JSON.parse(readFileSync(path, 'utf8')));
  if (isPixieCollectionOnly(config)) {
    const file = lstatSync(path);
    if (!file.isFile() || file.isSymbolicLink() || file.uid !== process.getuid() || (file.mode & 0o077)) fail('UNSAFE_STORAGE', 'Pixie collection configuration must be a private owned regular file.');
  }
  return config;
}
export function validateConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('INVALID_CONFIG', 'Configuration must be a JSON object.');
  const config = structuredClone(raw); id(config.guildId);
  if (config.applicationId !== undefined) id(config.applicationId);
  const pixieCollection = isPixieCollectionOnly(config);
  if (config.allowPostingPermissions !== undefined && typeof config.allowPostingPermissions !== 'boolean') fail('INVALID_CONFIG', 'allowPostingPermissions must be an explicit boolean.');
  if (config.preserveRawMessages !== undefined && typeof config.preserveRawMessages !== 'boolean') fail('INVALID_CONFIG', 'preserveRawMessages must be an explicit boolean.');
  if (!isAbsolute(config.dataDir ?? '')) fail('INVALID_CONFIG', 'dataDir must be absolute and outside the repository/SOV.');
  if (pixieCollection && existsSync(config.dataDir) && lstatSync(config.dataDir).isSymbolicLink()) fail('UNSAFE_STORAGE', 'Pixie data directory must not be a symlink.');
  config.dataDir = canonical(config.dataDir);
  for (const root of [process.cwd(), resolve(import.meta.dirname, '..'), resolve(process.env.HOME ?? '.', 'Vault'), '/workspace/vault',
    ...(pixieCollection ? [resolve(process.env.HOME ?? '.', 'Library/Application Support/Trueo Reader'), resolve(import.meta.dirname, '../../Trueo')] : [])]) {
    if (within(config.dataDir, canonical(root))) fail('UNSAFE_STORAGE', 'Raw data must be outside the repository and SOV.');
  }
  config.expectedSourceIds = strings(config.expectedSourceIds ?? [], 'expectedSourceIds');
  config.excludedSourceIds = strings(config.excludedSourceIds ?? [], 'excludedSourceIds');
  config.ticketRules ??= {};
  for (const field of ['categoryIds', 'threadParentIds', 'transcriptIds']) config.ticketRules[field] = strings(config.ticketRules[field] ?? [], `ticketRules.${field}`);
  if (config.ticketRules.snapshotMaxAgeSeconds !== undefined && (!Number.isSafeInteger(config.ticketRules.snapshotMaxAgeSeconds) || config.ticketRules.snapshotMaxAgeSeconds < 1)) fail('INVALID_CONFIG', 'Ticket snapshot freshness must be a positive number of seconds.');
  config.limits = { maxRequests: 2000, maxSeconds: 300, minFreeBytes: 268435456, minRequestIntervalMs: 1000, ...config.limits };
  for (const [key, value] of Object.entries(config.limits)) if (!Number.isSafeInteger(value) || value < 1) fail('INVALID_CONFIG', `Invalid limit: ${key}.`);
  if (pixieCollection) {
    if (config.limits.minRequestIntervalMs < 1000) fail('INVALID_CONFIG', 'Pixie collection-only mode requires at least 1000ms between request starts.');
    config.allowPostingPermissions ??= true;
    config.preserveRawMessages ??= true;
  }
  return config;
}
export function assertLive(config, { content = false } = {}) {
  const d = config.deployment ?? {};
  if (isPixieCollectionOnly(config)) {
    // Explicit mode replaces policy attestations with live discovery/content checks.
    // Storage/activation requirements are retained, just as in Trueo's profile.
    for (const key of ['enabled', 'persistentLocalDiskVerified', 'encryptionAtRestVerified']) {
      if (d[key] !== true) fail('LIVE_NOT_APPROVED', `Deployment check not satisfied: ${key}.`);
    }
    return;
  }
  const collectionOnly = d.privacyRequirements === 'not-required' && config.applicationId === '1566997217254973550' && config.guildId === '1285156773011001395';
  for (const key of ['enabled', 'persistentLocalDiskVerified', 'encryptionAtRestVerified', 'accessApproved', ...(collectionOnly ? [] : ['privacyApproved'])]) {
    if (d[key] !== true) fail('LIVE_NOT_APPROVED', `Deployment check not satisfied: ${key}.`);
  }
  if (config.deployment?.privacyRequirements === 'not-required' && (config.applicationId !== '1566997217254973550' || config.guildId !== '1285156773011001395')) fail('INVALID_CONFIG', 'This collection-only profile is scoped to Trueo Reader.');
  let privacyValid = false; try { privacyValid = new URL(d.privacyUrl).protocol === 'https:'; } catch { /* invalid notice URL */ }
  if (!collectionOnly && (!privacyValid || typeof d.deletionContact !== 'string' || !d.deletionContact.trim() || !Number.isSafeInteger(d.retentionDays) || d.retentionDays < 1)) fail('LIVE_NOT_APPROVED', 'Set approved privacy/deletion and retention settings.');
  if (content && config.ticketRules.reviewed !== true) fail('TICKET_RULES_UNVERIFIED', 'Review ticket routing/exclusions before content collection.');
}
export class Budget {
  constructor({ maxRequests = 2000, maxSeconds = 300, minRequestIntervalMs = 0 } = {}, { now = Date.now, signal } = {}) {
    if (!Number.isSafeInteger(minRequestIntervalMs) || minRequestIntervalMs < 0) fail('INVALID_CONFIG', 'Request pacing must be a nonnegative integer.');
    this.minRequestIntervalMs = minRequestIntervalMs;
    this.now = now; this.deadline = now() + maxSeconds * 1000; this.maxRequests = maxRequests; this.requests = 0; this.signal = signal;
  }
  check() { if (this.signal?.aborted) fail('CANCELLED', 'Collection cancelled; resume the pending run.'); if (this.now() >= this.deadline) fail('BUDGET_EXHAUSTED', 'Time budget exhausted; resume the pending run.'); }
  request() { this.check(); if (this.requests >= this.maxRequests) fail('BUDGET_EXHAUSTED', 'Request budget exhausted; resume the pending run.'); this.requests++; }
  async wait(ms) {
    if (!Number.isFinite(ms) || ms < 0) fail('BAD_RESPONSE', 'Invalid retry cooldown.');
    this.check(); if (ms >= this.deadline - this.now()) fail('RATE_LIMIT_PAUSE', 'Required cooldown exceeds remaining budget; resume later.', { retryAfterMs: Math.ceil(ms) });
    await new Promise((res, rej) => {
      const stop = () => { clearTimeout(timer); rej(new ReaderError('CANCELLED', 'Collection cancelled.')); };
      const timer = setTimeout(() => { this.signal?.removeEventListener('abort', stop); res(); }, ms);
      this.signal?.addEventListener('abort', stop, { once: true });
    }); this.check();
  }
}
export function messageLink(guild, channel, message) { return `https://discord.com/channels/${id(guild)}/${id(channel)}/${id(message)}`; }
export function parseMessageLink(link, guild) {
  let url; try { url = new URL(link); } catch { fail('INVALID_LINK', 'Expected a Discord message link.'); }
  const m = /^\/channels\/(\d+)\/(\d+)\/(\d+)$/.exec(url.pathname);
  if (url.protocol !== 'https:' || url.hostname !== 'discord.com' || url.port || url.username || url.password || url.search || url.hash || !m || m[1] !== guild) fail('INVALID_LINK', 'Only message links for the configured Discord server are allowed.');
  return { channelId: id(m[2]), messageId: id(m[3]) };
}
