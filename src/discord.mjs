import { REST } from '@discordjs/rest';
import { Budget, ReaderError, fail, id } from './core.mjs';

export function guardTransport(url, method) {
  const u = new URL(url);
  if (u.origin !== 'https://discord.com' || u.username || u.password || !u.pathname.startsWith('/api/v10/') || method !== 'GET') fail('ROUTE_DENIED', 'Only fixed-origin Discord GET requests are allowed.');
}
export function guardRoute(route, guildId, channels, query = {}, selfId) {
  const guild = id(guildId);
  const exact = ['/users/@me', '/oauth2/applications/@me', `/guilds/${guild}`, `/guilds/${guild}/channels`, `/guilds/${guild}/roles`, `/guilds/${guild}/threads/active`];
  if (exact.includes(route)) return;
  if (selfId && route === `/guilds/${guild}/members/${id(selfId)}`) return; // only the bot's own member record
  if (route === `/guilds/${guild}/messages/search`) {
    const list = query.channel_id;
    if (!Array.isArray(list) || !list.length || list.some(c => !channels.has(c))) fail('ROUTE_DENIED', 'Native search must be restricted to approved channels.'); return;
  }
  const m = /^\/channels\/(\d+)\/(messages(?:\/\d+)?|threads\/search|threads\/archived\/(?:public|private)|users\/@me\/threads\/archived\/private)$/.exec(route);
  if (!m || !channels.has(m[1])) fail('ROUTE_DENIED', 'Route/channel outside the read-only allowlist.');
}
export class DiscordReader {
  #rest; #guild; #channels = new Set(); #invalid = false; #self; #application; #lastRequestAt = -Infinity; #transportTail = Promise.resolve();
  constructor({ token, guildId, budget = new Budget(), rest }) {
    this.#guild = id(guildId); this.budget = budget; this.httpRequests = 0;
    if (!token && !rest) fail('TOKEN_REQUIRED', 'Provision DISCORD_BOT_TOKEN through the approved secret mechanism.');
    this.#rest = rest ?? new REST({ version: '10', api: 'https://discord.com/api', authPrefix: 'Bot', retries: 0, rejectOnRateLimit: () => true, timeout: 15000,
      makeRequest: async (url, init) => {
        guardTransport(url, init.method);
        // Serialize start slots across REST buckets too. Concurrent requests
        // must not all wake from the same delay and burst together.
        await (this.#transportTail = this.#transportTail.catch(() => {}).then(async () => {
          this.budget.check();
          const delay = (this.budget.minRequestIntervalMs ?? 0) - (this.budget.now() - this.#lastRequestAt);
          if (delay > 0) await this.budget.wait(delay);
          this.budget.check(); this.#lastRequestAt = this.budget.now();
        }));
        this.httpRequests++;
        const remaining = Math.max(1, this.budget.deadline - this.budget.now());
        const signals = [init.signal, this.budget.signal, AbortSignal.timeout(Math.min(15000, remaining))].filter(Boolean);
        return fetch(url, { ...init, signal: AbortSignal.any(signals), redirect: 'error' });
      }
    }).setToken(token);
  }
  approve(channels) { this.#channels = new Set(channels.map(id)); }
  async #get(route, params = {}) {
    guardRoute(route, this.#guild, this.#channels, params, this.#self?.id);
    if (this.#invalid) fail('INVALID_TOKEN', 'Token rejected; stop and rotate/re-provision credentials.');
    const query = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) for (const item of Array.isArray(v) ? v : [v]) query.append(k, String(item));
    for (let attempt = 0; ; attempt++) {
      this.budget.request();
      try { return await this.#rest.get(route, { query, signal: this.budget.signal }); }
      catch (err) {
        if (err instanceof ReaderError) throw err;
        if (err.status === 401) { this.#invalid = true; fail('INVALID_TOKEN', 'Discord rejected the bot token.'); }
        if (err.status === 403 || err.status === 404) fail('SOURCE_INACCESSIBLE', 'Discord denied access or the source is unavailable.', { httpStatus: err.status });
        const delays = [err.timeToReset, err.retryAfter].filter(v => Number.isFinite(v) && v >= 0);
        const cooldown = delays.length ? Math.max(...delays) : undefined;
        if (err.name === 'RateLimitError' || err.status === 429) {
          if (!Number.isFinite(cooldown) || cooldown < 0) fail('RATE_LIMIT_PAUSE', 'Discord rate limit requires a later retry.');
          if (attempt >= 3) fail('RATE_LIMIT_PAUSE', 'Rate-limit retry budget exhausted.', { retryAfterMs: Math.ceil(cooldown) });
          await this.budget.wait(cooldown + 50); continue;
        }
        if (attempt < 2 && (!err.status || err.status >= 500)) { await this.budget.wait(250 * 2 ** attempt); continue; }
        fail('DISCORD_REQUEST_FAILED', 'Discord request failed; retry/resume without advancing the failed page.', { httpStatus: err.status ?? null });
      }
    }
  }
  async identity() { this.#self = await this.#get('/users/@me'); if (!this.#self.bot) fail('BOT_REQUIRED', 'Only a bot identity is allowed.'); return this.#self; }
  async application() { return this.#application ??= await this.#get('/oauth2/applications/@me'); }
  async ownMember() { if (!this.#self) await this.identity(); return this.#get(`/guilds/${this.#guild}/members/${id(this.#self.id)}`); }
  guild() { return this.#get(`/guilds/${this.#guild}`); }
  channels() { return this.#get(`/guilds/${this.#guild}/channels`); }
  roles() { return this.#get(`/guilds/${this.#guild}/roles`); }
  activeThreads() { return this.#get(`/guilds/${this.#guild}/threads/active`); }
  async threadSearch(channel, { name, archived = false, offset = 0 } = {}) {
    if (typeof archived !== 'boolean' || !Number.isSafeInteger(offset) || offset < 0 || offset > 9975 ||
        (name !== undefined && (typeof name !== 'string' || name.length < 1 || name.length > 100))) fail('INVALID_QUERY', 'Invalid bounded thread search.');
    for (let attempt = 0; ; attempt++) {
      const page = await this.#get(`/channels/${id(channel)}/threads/search`, {
        name, archived, sort_by: 'creation_time', sort_order: 'desc', limit: 25, offset, tag_setting: 'match_some',
      });
      if (page.code === 110000) {
        if (attempt >= 3 || !Number.isFinite(page.retry_after) || page.retry_after < 0) fail('THREAD_INDEX_NOT_READY', 'Thread search index unavailable; no completeness claim.');
        await this.budget.wait(Math.max(1000, page.retry_after * 1000)); continue;
      }
      if (!Array.isArray(page.threads) || page.threads.length > 25 || typeof page.has_more !== 'boolean' ||
          !Number.isSafeInteger(page.total_results) || page.total_results < 0) fail('BAD_RESPONSE', 'Invalid thread-search metadata.');
      // The endpoint can include first_messages. Discard them: this operation
      // discovers metadata only and never imports unrequested message bodies.
      return { threads: page.threads, has_more: page.has_more, total_results: page.total_results };
    }
  }
  archived(channel, kind, before) {
    if (!['public', 'private', 'joined-private'].includes(kind)) fail('ROUTE_DENIED', 'Unsupported archive kind.');
    return this.#get(`/channels/${id(channel)}/${kind === 'joined-private' ? 'users/@me/threads/archived/private' : `threads/archived/${kind}`}`, { limit: 100, before });
  }
  history(channel, params) { return this.#get(`/channels/${id(channel)}/messages`, params); }
  message(channel, message) { return this.#get(`/channels/${id(channel)}/messages/${id(message)}`); }
  search(params) { return this.#get(`/guilds/${this.#guild}/messages/search`, params); }
}
