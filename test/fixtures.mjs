import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Budget, compareIds, snowflakeAt } from '../src/core.mjs';
export const GUILD = '1483585682621337825';
export const START = Date.parse('2026-10-19T00:00:00Z');
export function config(dir) { return { guildId: GUILD, dataDir: dir, inventoryReviewed: true, expectedSourceIds: [], excludedSourceIds: [], ticketRules: { reviewed: true, categoryIds: [], threadParentIds: [], transcriptIds: [] }, limits: { minFreeBytes: 1, maxRequests: 2000, maxSeconds: 300 } }; }
export function temp(t) { const dir = mkdtempSync(join(tmpdir(), 'pixie-reader-test-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; }
export function msg(n, source = '100', ms = START + n) { return { id: (BigInt(snowflakeAt(ms)) + BigInt(n % 4096)).toString(), channel_id: source, author: { id: '400', username: 'fixture', bot: false }, content: `message ${n}`, timestamp: new Date(ms).toISOString(), type: 0, embeds: [], attachments: [], components: [], mentions: [] }; }
export class FixtureAPI {
  constructor(messages = [], channels = [{ id: '100', type: 0, name: 'general', permission_overwrites: [] }]) {
    this.messages = messages; this.channelList = channels; this.calls = []; this.approved = [];
    this.budget = new Budget({ maxRequests: 10000, maxSeconds: 300 });
    this.archive = async () => ({ threads: [], has_more: false }); this.active = { threads: [] };
  }
  call(kind, data) { this.budget.request(); this.calls.push({ kind, ...data }); }
  approve(ids) { this.approved = ids; }
  async identity() { this.call('identity'); return { id: '300', bot: true }; }
  async guild() { this.call('guild'); return { id: GUILD, owner_id: '999' }; }
  async ownMember() { this.call('ownMember'); return { roles: [] }; }
  async roles() { this.call('roles'); return [{ id: GUILD, permissions: '66560' }]; }
  async channels() { this.call('channels'); return this.channelList; }
  async activeThreads() { this.call('active'); return this.active; }
  async archived(channel, kind, before) { this.call('archive', { channel, archiveKind: kind, before }); return this.archive(channel, kind, before); }
  async history(channel, opts) {
    this.call('history', { channel, ...opts });
    const all = this.messages.filter(m => m.channel_id === channel).sort((a, b) => compareIds(b.id, a.id));
    if (opts.around) return all.slice(0, opts.limit);
    return all.filter(m => !opts.before || compareIds(m.id, opts.before) < 0).slice(0, opts.limit);
  }
  async message(channel, id) { this.call('message', { channel, id }); const m = this.messages.find(m => m.channel_id === channel && m.id === id); if (!m) throw new Error('missing'); return m; }
  async application() { return { flags: 1 << 19 }; }
  async search() { this.call('search'); return { messages: [], total_results: 0 }; }
}
