import { acceptsPosting, compareIds, errorResult, fail, id, isPixieCollectionOnly } from './core.mjs';

const VIEW = 1n << 10n, HISTORY = 1n << 16n, ADMIN = 8n;
const mask = bits => bits.reduce((value, bit) => value | (1n << BigInt(bit)), 0n);
const POSTING = mask([6, 11, 12, 35, 36, 38, 46, 49]);
// Include moderation/events/expressions/nickname/voice-management/pinning,
// not only the older role/channel/message management flags.
const MANAGEMENT = mask([1, 2, 3, 4, 5, 13, 22, 23, 24, 27, 28, 29, 30, 33, 34, 40, 43, 44, 48, 51]);
const FORBIDDEN = MANAGEMENT | POSTING;
const TEXT = new Set([0, 5, 10, 11, 12]);
const CONTAINER = new Set([0, 5, 15, 16]);
export function permissionRisk(bits, { allowPostingPermissions = false, allowElevatedPermissions = false } = {}) {
  bits = BigInt(bits);
  const postingPermissionsPresent = !!(bits & POSTING);
  const elevatedPermissionsPresent = !!(bits & MANAGEMENT);
  return { unsafe: !!(bits & ((allowElevatedPermissions ? 0n : MANAGEMENT) | (allowPostingPermissions ? 0n : POSTING))),
    elevatedPermissionsPresent, elevatedWarning: elevatedPermissionsPresent && allowElevatedPermissions,
    postingPermissionsPresent, postingWarning: postingPermissionsPresent && allowPostingPermissions };
}
export function permissions(channel, guild, roles, member, selfId, { allowPostingPermissions = false, allowElevatedPermissions = false } = {}) {
  const assigned = new Set([guild.id, ...(member.roles ?? [])]);
  let bits = roles.filter(r => assigned.has(r.id)).reduce((p, r) => p | BigInt(r.permissions), 0n);
  if ((bits & ADMIN) || guild.owner_id === selfId) return { readable: true, unsafe: !allowElevatedPermissions,
    elevatedPermissionsPresent: true, elevatedWarning: allowElevatedPermissions, bits: bits.toString() };
  const ow = channel.permission_overwrites ?? [];
  const everyone = ow.find(o => o.id === guild.id && Number(o.type) === 0);
  if (everyone) bits = (bits & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  const roleOw = ow.filter(o => Number(o.type) === 0 && o.id !== guild.id && assigned.has(o.id));
  bits = (bits & ~roleOw.reduce((p, o) => p | BigInt(o.deny), 0n)) | roleOw.reduce((p, o) => p | BigInt(o.allow), 0n);
  const own = ow.find(o => o.id === selfId && Number(o.type) === 1);
  if (own) bits = (bits & ~BigInt(own.deny)) | BigInt(own.allow);
  return { readable: (bits & (VIEW | HISTORY)) === (VIEW | HISTORY),
    ...permissionRisk(bits, { allowPostingPermissions, allowElevatedPermissions }), bits: bits.toString() };
}
export function classify(source, config, ticketSnapshot, now = Date.now()) {
  if (isPixieCollectionOnly(config)) {
    return { selection: config.excludedSourceIds.includes(source.id) || config.excludedSourceIds.includes(source.parent_id) ? 'excluded' : 'included',
      ticketState: null, stateBasis: 'all-readable-no-ticket-state-filter' };
  }
  const rules = config.ticketRules;
  if (config.excludedSourceIds.includes(source.id) || rules.transcriptIds.includes(source.id) || config.excludedSourceIds.includes(source.parent_id) || rules.transcriptIds.includes(source.parent_id)) return { selection: 'excluded', ticketState: null };
  const isThread = [10, 11, 12].includes(source.type);
  const ticket = isThread ? rules.threadParentIds.includes(source.parent_id) : rules.categoryIds.includes(source.parent_id);
  if (!ticket) return { selection: 'included', ticketState: null };
  if (!rules.reviewed) return { selection: 'unknown-ticket', ticketState: 'unknown' };
  if (!isThread && rules.categoriesContainOnlyOpenTickets === true) return { selection: 'included', ticketState: 'open', stateBasis: 'team-verified-category-rule' };
  const age = ticketSnapshot ? now - Date.parse(ticketSnapshot.capturedAt) : Infinity;
  if (!ticketSnapshot || !Number.isFinite(age) || age < 0 || age > (rules.snapshotMaxAgeSeconds ?? 3600) * 1000) return { selection: 'unknown-ticket', ticketState: 'unknown' };
  if (ticketSnapshot.openSourceIds?.includes(source.id)) return { selection: 'included', ticketState: 'open', stateBasis: 'team-supplied-open-inventory', stateObservedAt: ticketSnapshot.capturedAt };
  if (ticketSnapshot.closedSourceIds?.includes(source.id)) return { selection: 'excluded', ticketState: 'closed', stateBasis: 'team-supplied-closed-inventory' };
  return { selection: 'unknown-ticket', ticketState: 'unknown' };
}
export async function discover(api, config, { ticketSnapshot, now = Date.now } = {}) {
  const pixieCollection = isPixieCollectionOnly(config);
  const startedAt = new Date(now()).toISOString();
  const app = pixieCollection ? await verifyApplication(api, config) : undefined;
  const self = await api.identity();
  if (pixieCollection && (!self.bot || self.id !== config.applicationId || (app.bot?.id && app.bot.id !== self.id))) fail('WRONG_BOT', 'Pixie bot identity does not match its application.');
  const guild = await api.guild();
  if (guild.id !== config.guildId) fail('WRONG_SERVER', 'Discord server identity did not match configuration.');
  const roles = await api.roles(); const member = await api.ownMember(); const channels = await api.channels();
  if (!Array.isArray(channels) || !Array.isArray(roles) || !Array.isArray(member.roles)) fail('BAD_RESPONSE', 'Invalid inventory metadata.');
  for (const channel of channels) if (channel.guild_id && channel.guild_id !== config.guildId) fail('WRONG_SERVER', 'Discovered a cross-server channel.');
  const accessFor = channel => permissions(channel, guild, roles, member, self.id, {
    allowPostingPermissions: acceptsPosting(config), allowElevatedPermissions: pixieCollection });
  const parents = new Map(channels.map(c => [id(c.id), c]));
  const sources = new Map(), issues = [];
  const blockedIds = new Set([...config.excludedSourceIds, ...(pixieCollection ? [] : config.ticketRules.transcriptIds)]);
  const excludedAncestor = channel => {
    const visited = new Set();
    while (channel && !visited.has(channel.id)) {
      if (blockedIds.has(channel.id)) return true;
      visited.add(channel.id); channel = parents.get(channel.parent_id);
    }
    return false;
  };
  const permittedParents = channels.filter(c => CONTAINER.has(c.type) && accessFor(c).readable && !accessFor(c).unsafe && !excludedAncestor(c));
  api.approve(permittedParents.map(c => c.id));
  const add = channel => {
    id(channel.id); if (channel.guild_id && channel.guild_id !== config.guildId) fail('WRONG_SERVER', 'Discovered a cross-server source.');
    if (!TEXT.has(channel.type)) return;
    const parent = [10, 11, 12].includes(channel.type) ? parents.get(channel.parent_id) : channel;
    if (!parent) {
      issues.push({ sourceId: channel.id, code: 'UNKNOWN_PARENT' });
      sources.set(channel.id, { id: channel.id, name: channel.name, type: channel.type, parent_id: channel.parent_id ?? null, selection: 'inaccessible', access: { readable: false, unsafe: false }, ticketState: null });
      return;
    }
    const access = accessFor(parent);
    let state = classify(channel, config, ticketSnapshot, now());
    let ancestor = channel; const visited = new Set();
    while (ancestor && !visited.has(ancestor.id)) {
      visited.add(ancestor.id);
      if (blockedIds.has(ancestor.id)) { state = { selection: 'excluded', ticketState: state.ticketState }; break; }
      ancestor = parents.get(ancestor.parent_id);
    }
    if ([10, 11, 12].includes(channel.type) && state.selection === 'included' && state.ticketState === null) {
      const inherited = classify(parent, config, ticketSnapshot, now());
      if (inherited.ticketState !== null || inherited.selection !== 'included') state = inherited;
    }
    const source = { id: channel.id, name: channel.name, type: channel.type, parent_id: channel.parent_id ?? null,
      ancestorIds: [...visited],
      archived: channel.thread_metadata?.archived ?? false, locked: channel.thread_metadata?.locked ?? false,
      access, ...state };
    if (!access.readable && source.selection !== 'excluded') source.selection = 'inaccessible';
    else if (access.unsafe && source.selection === 'included') source.selection = 'unsafe-permissions';
    sources.set(source.id, source);
  };
  channels.forEach(add);
  try { const active = await api.activeThreads(); active.threads.forEach(add); }
  catch (e) { if (e.code === 'INVALID_TOKEN') throw e; issues.push({ area: 'active-threads', ...errorResult(e) }); }
  for (const parent of permittedParents) {
    if (blockedIds.has(parent.id)) continue;
    const access = accessFor(parent);
    const canListPrivate = pixieCollection && (guild.owner_id === self.id || !!(BigInt(access.bits) & (ADMIN | (1n << 34n))));
    // Guild active-thread enumeration can omit unjoined private tickets even
    // while the channel-scoped APIs permit access. Reconcile against the bot-
    // supported thread-search endpoint; never join or unarchive to discover.
    if (canListPrivate && parent.type === 0 && typeof api.threadSearch === 'function') {
      try {
        const seen = new Set();
        for (let offset = 0; ; offset += 25) {
          if (offset > 9975) fail('THREAD_SEARCH_LIMIT', 'Active thread search exceeded its pagination limit.');
          const page = await api.threadSearch(parent.id, { archived: false, offset });
          if (!Array.isArray(page.threads) || page.threads.length > 25 || typeof page.has_more !== 'boolean') fail('BAD_RESPONSE', 'Invalid active thread-search page.');
          for (const thread of page.threads) {
            if (thread.parent_id !== parent.id || ![10, 11, 12].includes(thread.type)) fail('WRONG_PARENT', 'Thread-search source does not match its approved parent.');
            if (seen.has(id(thread.id))) fail('CURSOR_STALLED', 'Thread-search pagination repeated a thread.');
            seen.add(thread.id); add(thread);
          }
          if (!page.has_more) break;
          if (!page.threads.length) fail('CURSOR_STALLED', 'Thread search has_more without results.');
        }
      } catch (e) { if (e.code === 'INVALID_TOKEN') throw e; issues.push({ sourceId: parent.id, area: 'active-thread-search', ...errorResult(e) }); }
    }
    for (const kind of parent.type === 0 ? ['public', canListPrivate ? 'private' : 'joined-private'] : ['public']) {
      let cursor;
      try {
        while (true) {
          const page = await api.archived(parent.id, kind, cursor);
          if (!Array.isArray(page.threads) || typeof page.has_more !== 'boolean') fail('BAD_RESPONSE', 'Invalid archive page.');
          page.threads.forEach(add);
          if (!page.has_more) break;
          if (!page.threads.length) fail('CURSOR_STALLED', 'Archive returned has_more without records.');
          const next = kind === 'joined-private' ? page.threads.map(t => id(t.id)).sort(compareIds)[0] : page.threads.map(t => t.thread_metadata?.archive_timestamp).sort()[0];
          if (!next || (cursor && (kind === 'joined-private' ? compareIds(next, cursor) >= 0 : next >= cursor))) fail('CURSOR_STALLED', 'Archive cursor did not advance.');
          cursor = next;
        }
      } catch (e) { if (e.code === 'INVALID_TOKEN') throw e; issues.push({ sourceId: parent.id, area: `${kind}-archives`, ...errorResult(e) }); }
    }
  }
  for (const expected of pixieCollection ? [] : config.expectedSourceIds) {
    const parent = parents.get(expected);
    if (!sources.has(expected) && !parent) issues.push({ sourceId: expected, code: 'EXPECTED_SOURCE_MISSING' });
    else if (parent && !accessFor(parent).readable) issues.push({ sourceId: expected, code: 'EXPECTED_SOURCE_INACCESSIBLE' });
    else if (parent && !TEXT.has(parent.type) && ![4, 15, 16].includes(parent.type)) issues.push({ sourceId: expected, code: 'EXPECTED_SOURCE_UNSUPPORTED', channelType: parent.type });
  }
  if (!pixieCollection && config.inventoryReviewed !== true) issues.push({ code: 'INVENTORY_NOT_REVIEWED', message: 'Team must compare this list against intended scope; never-visible sources are unknown.' });
  const unavailableSources = channels.filter(c => !TEXT.has(c.type)).map(c => ({ id: c.id, name: c.name, type: c.type,
    status: excludedAncestor(c) ? 'excluded' : !accessFor(c).readable ? 'inaccessible' : accessFor(c).unsafe ? 'unsafe-permissions' : [15, 16].includes(c.type) ? 'thread-container' : c.type === 4 ? 'category-container' : 'unsupported' }));
  api.approve([...sources.values()].filter(s => s.selection === 'included').map(s => s.id));
  return { guildId: guild.id, botId: self.id, startedAt, finishedAt: new Date(now()).toISOString(), sources: [...sources.values()], unavailableSources,
    ...(pixieCollection ? { scope: 'Fresh bot-readable sources, including accessible tickets, guild active threads reconciled with channel-scoped active thread search where existing Manage Threads/Admin access permits, public archives and all permitted private archives; otherwise joined-private archives. No ticket state is inferred.', limitation: 'Never-visible channels, unavailable search indexes, private archives without sufficient access, deleted messages and unsupported channel types are not certified.' } : {}),
    containers: permittedParents.filter(c => [15, 16].includes(c.type)).map(c => ({ id: c.id, name: c.name, type: c.type })),
    warnings: [...sources.values()].flatMap(s => [
      ...(s.access.postingWarning ? [{ sourceId: s.id, code: 'POSTING_PERMISSIONS_ACCEPTED', message: 'Operator accepted ordinary posting privileges; collector remains GET-only, but a stolen token could post.' }] : []),
      ...(s.access.elevatedWarning ? [{ sourceId: s.id, code: 'ELEVATED_PERMISSIONS_ACCEPTED', message: 'Human-authorized Pixie collection accepts existing management/Admin powers. Collector remains GET-only; a stolen token could exercise those powers.' }] : []),
    ]), issues };
}
export function chooseSources(inventory, selectedIds) {
  if (!selectedIds?.length) return inventory.sources;
  const wanted = new Set(selectedIds.map(id));
  return [...wanted].map(sourceId => inventory.sources.find(s => s.id === sourceId) ?? { id: sourceId, selection: 'inaccessible', access: { readable: false }, ticketState: 'unknown' });
}
export async function verifyApplication(api, config) {
  const app = await api.application();
  if (config.applicationId && app.id !== config.applicationId) fail('WRONG_APPLICATION', 'Provisioned token does not belong to the configured bot application.');
  return app;
}
export async function verifyContent(api, config, inventory) {
  const app = await verifyApplication(api, config);
  if (!(BigInt(app.flags ?? 0) & ((1n << 18n) | (1n << 19n)))) fail('CONTENT_UNVERIFIED', 'Application flags do not confirm Message Content access.');
  if (isPixieCollectionOnly(config)) return verifyAutomaticContent(api, config, inventory);
  const c = config.contentCanary;
  if (!c || typeof c.expectedText !== 'string' || !c.expectedText.length || !inventory.sources.some(s => s.id === c.channelId && s.selection === 'included')) fail('CONTENT_UNVERIFIED', 'Configure a known ordinary unmentioned user-message canary in an approved source.');
  const m = await api.message(id(c.channelId), id(c.messageId));
  if (m.id !== c.messageId || m.channel_id !== c.channelId || (config.guildId && m.guild_id && m.guild_id !== config.guildId)) fail('CONTENT_UNVERIFIED', 'Canary response identity did not match the requested server/channel/message.');
  if (m.author?.bot || m.webhook_id || m.author?.id === inventory.botId || m.mentions?.some(u => u.id === inventory.botId) || m.content !== c.expectedText) fail('CONTENT_UNVERIFIED', 'Ordinary unmentioned user-message canary did not match.');
  return { verified: true, checkedAt: new Date().toISOString() };
}

// At most five history pages of 20 records and one exact-message GET. No text
// is persisted in config/results, and bot/mention exceptions cannot prove access.
async function verifyAutomaticContent(api, config, inventory) {
  if (inventory.guildId !== config.guildId || inventory.botId !== config.applicationId) fail('WRONG_TARGET', 'Content check requires the current Pixie identity inventory.');
  const candidates = inventory.sources.filter(s => s.selection === 'included' && s.access?.readable && !s.access.unsafe);
  candidates.sort((a, b) => Number(b.type === 0) - Number(a.type === 0) || compareIds(a.id, b.id));
  let sourcesChecked = 0;
  for (const source of candidates.slice(0, 5)) {
    let page;
    sourcesChecked++;
    try { page = await api.history(source.id, { limit: 20 }); }
    catch (e) { if (e.code === 'SOURCE_INACCESSIBLE') continue; throw e; }
    if (!Array.isArray(page) || page.length > 20) fail('BAD_RESPONSE', 'Invalid bounded content sample.');
    for (const m of page) {
      id(m.id);
      if (m.channel_id !== source.id || (m.guild_id && m.guild_id !== config.guildId)) fail('CONTENT_UNVERIFIED', 'Content sample identity did not match its source.');
    }
    const ordinary = m => m.type === 0 && typeof m.author?.id === 'string' && !m.author.bot && !m.webhook_id && m.author.id !== inventory.botId
      && Array.isArray(m.mentions) && !m.mentions.some(u => u.id === inventory.botId) && typeof m.content === 'string' && !!m.content.trim();
    const sample = page.find(ordinary);
    if (!sample) continue;
    const exact = await api.message(source.id, sample.id);
    if (exact.id !== sample.id || exact.channel_id !== source.id || (exact.guild_id && exact.guild_id !== config.guildId) || !ordinary(exact) || exact.content !== sample.content) fail('CONTENT_UNVERIFIED', 'Automatic ordinary-message readback did not match.');
    return { verified: true, method: 'bounded-ordinary-message-readback', sourceId: source.id, messageId: sample.id, sourcesChecked, checkedAt: new Date().toISOString(),
      limitation: 'One sampled ordinary message confirms content access; per-source collection results establish actual retrieval. Not proof of complete history.' };
  }
  fail('CONTENT_UNVERIFIED', 'No ordinary unmentioned user text found in the bounded sample; no message-access claim can be made.');
}
