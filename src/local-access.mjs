// macOS on-demand adapter. It does not deploy/dispatch to the Grok computer.
import { constants, closeSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { errorResult, fail, loadConfig } from './core.mjs';
import { permissions } from './sources.mjs';

export const PIXIE_APPLICATION = '1561958581408899144';
export const PIXIE_KEYCHAIN_SERVICE = 'Pixie Reader Discord Bot';
const GUILDS = { pixie: '1483585682621337825', test: '1480800659451154554' };
const COMMANDS = new Set(['check', 'doctor', 'inventory', 'verify-content', 'pull', 'collect', 'resume', 'read', 'search', 'export', 'pack', 'backup', 'status']);
export const NETWORK_COMMANDS = new Set(['check', 'inventory', 'verify-content', 'pull', 'collect', 'resume', 'read', 'search']);
export function needsCredential(request, options = {}) {
  if (request.command !== 'search') return NETWORK_COMMANDS.has(request.command);
  // Inspect with the CLI's parser, including repeated/equal-form options. Invalid
  // arguments fail before any credential read, rather than guessing a backend.
  return (options.backend ?? 'local') !== 'local';
}

export function localProfile(name = 'pixie', home = homedir()) {
  if (!Object.hasOwn(GUILDS, name)) fail('USAGE', 'Profile must be pixie or test.');
  const root = join(home, 'Library', 'Application Support', 'Pixie Reader');
  const base = join(root, `${name === 'test' ? 'test' : 'server'}-${GUILDS[name]}`);
  return { name, applicationId: PIXIE_APPLICATION, guildId: GUILDS[name], root, base,
    configPath: join(base, 'config.local.json'), dataDir: join(base, 'data'), resultPath: join(base, 'latest-access-result.json') };
}
export function localRequest(argv) {
  const args = [...argv]; let profile = 'pixie';
  if (args[0] === '--profile') { args.shift(); profile = args.shift(); if (!profile) fail('USAGE', '--profile needs pixie or test.'); }
  else if (args[0]?.startsWith('--profile=')) profile = args.shift().slice('--profile='.length);
  localProfile(profile);
  const command = args.shift() ?? '--help';
  if (command === '--help' || command === '-h') return { profile, command: '--help', args: [] };
  if (!COMMANDS.has(command)) fail('USAGE', 'Unsupported command. Use --help.');
  if (args.some(a => /^--(?:config|token|profile)(?:=|$)/.test(a))) fail('USAGE', 'Credential/config overrides are not supported. Choose --profile before the command.');
  if (command === 'check' && args.length) fail('USAGE', 'check accepts no extra arguments and reads no message bodies.');
  return { profile, command, args };
}
function privatePath(path, directory) {
  let s; try { s = lstatSync(path); } catch { fail('LOCAL_SETUP_REQUIRED', 'Private Pixie configuration or credential location is missing.'); }
  if (s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile()) || s.uid !== process.getuid() || (s.mode & 0o077)) {
    fail('UNSAFE_LOCAL_STATE', 'Private Pixie files/directories must be owned by this user, non-symlink and mode 0600/0700 or stricter.');
  }
}
export function validateLocalProfile(profile) {
  privatePath(profile.root, true); privatePath(profile.base, true); privatePath(profile.configPath, false); privatePath(profile.dataDir, true);
  const config = loadConfig(profile.configPath);
  if (config.applicationId !== profile.applicationId || config.guildId !== profile.guildId) fail('WRONG_TARGET', 'Private configuration does not match the selected Pixie application/server.');
  if (config.dataDir !== realpathSync(profile.dataDir)) fail('WRONG_STORAGE', 'Each local profile must use its own fixed private data directory.');
  return config;
}
function keychainCredential() {
  try {
    return execFileSync('/usr/bin/security', ['find-generic-password', '-a', PIXIE_APPLICATION, '-s', PIXIE_KEYCHAIN_SERVICE, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000, maxBuffer: 16384 }).replace(/\r?\n$/, '');
  } catch { fail('TOKEN_REQUIRED', 'No usable dedicated Pixie credential. Existing Grok/Trueo credentials are never selected.'); }
}
export function localCredential(home = homedir(), { keychain = keychainCredential, authorized = false } = {}) {
  // File existence and previous test use are never authorization. Fail before
  // inspecting a credential path or starting the Keychain helper.
  if (authorized !== true) fail('LOCAL_ACCESS_NOT_APPROVED', 'Codex credential use is on hold until the human explicitly approves it; no credential was loaded.');
  // Reuse the already-provisioned Pixie-only private file; do not copy/migrate it.
  const existing = localProfile('test', home), path = join(existing.base, 'bot-token');
  let token, source;
  // lstat handles dangling symlinks too, rather than silently falling back.
  let present = false;
  try { lstatSync(path); present = true; } catch (e) { if (e.code !== 'ENOENT') fail('UNSAFE_LOCAL_STATE', 'Cannot inspect the dedicated Pixie credential.'); }
  if (present) {
    privatePath(existing.root, true); privatePath(existing.base, true); privatePath(path, false);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const s = fstatSync(fd);
      if (!s.isFile() || s.uid !== process.getuid() || (s.mode & 0o077) || s.size > 16384) fail('UNSAFE_LOCAL_STATE', 'Dedicated Pixie credential protection check failed.');
      token = readFileSync(fd, 'utf8'); source = 'protected-pixie-file';
    } finally { closeSync(fd); }
  } else { token = keychain(); source = 'pixie-macos-keychain'; }
  if (typeof token !== 'string' || !token.length || /\s/.test(token)) fail('TOKEN_REQUIRED', 'The dedicated Pixie credential is empty or invalid.');
  return { token, source };
}
export async function verifyLocalApplication(api, profile) {
  const app = await api.application();
  if (app.id !== profile.applicationId) fail('WRONG_APPLICATION', 'Credential does not belong to Pixie Reader. No guild/channel request was made.');
  return app;
}
export async function checkLocalAccess(api, config, profile) {
  const app = await verifyLocalApplication(api, profile);
  const bot = await api.identity();
  if (app.bot?.id && app.bot.id !== bot.id) fail('WRONG_BOT', 'Bot identity does not match the Pixie application.');
  const guild = await api.guild();
  if (guild.id !== profile.guildId) fail('WRONG_SERVER', 'Discord returned an unexpected server.');
  const channels = await api.channels();
  if (!Array.isArray(channels)) fail('BAD_RESPONSE', 'Unexpected channel list.');
  const roles = await api.roles(), member = await api.ownMember();
  const checks = channels.filter(c => [0, 5, 15, 16].includes(c.type)).map(c => permissions(c, guild, roles, member, bot.id,
    { allowPostingPermissions: config.allowPostingPermissions === true }));
  return { status: 'metadata-access-verified', botId: bot.id,
    messageContentFlagEnabled: !!(BigInt(app.flags ?? 0) & ((1n << 18n) | (1n << 19n))),
    counts: { channelContainers: checks.length, readableEligible: checks.filter(c => c.readable && !c.unsafe).length,
      unsafePermissions: checks.filter(c => c.unsafe).length, missingReadAccess: checks.filter(c => !c.readable).length,
      acceptedPostingWarnings: checks.filter(c => c.postingWarning).length },
    deploymentEnabled: config.deployment?.enabled === true, inventoryReviewed: config.inventoryReviewed === true,
    messageAccessVerified: false, messageBodiesRead: 0, checkpointChanges: false,
    warning: 'Metadata only, not a full thread inventory or content canary. Collector approval gates are unchanged; local and Grok databases are separate.' };
}
export function saveLocalResult(profile, result, credentialSource) {
  privatePath(profile.root, true); privatePath(profile.base, true);
  if (existsSync(profile.resultPath) && lstatSync(profile.resultPath).isSymbolicLink()) fail('UNSAFE_LOCAL_STATE', 'Result destination must not be a symlink.');
  const output = { checkedAt: new Date().toISOString(), profile: profile.name, applicationId: profile.applicationId, guildId: profile.guildId,
    credentialSource, status: result.status };
  // Explicit allowlist: never serialize token, API objects, names or message bodies.
  for (const field of ['botId', 'messageContentFlagEnabled', 'counts', 'deploymentEnabled', 'inventoryReviewed', 'messageAccessVerified', 'messageBodiesRead', 'checkpointChanges', 'warning']) {
    if (result[field] !== undefined) output[field] = result[field];
  }
  if (result.error) output.error = errorResult(result.error);
  const temporary = `${profile.resultPath}.${randomUUID()}.tmp`;
  try { writeFileSync(temporary, JSON.stringify(output, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); renameSync(temporary, profile.resultPath); }
  finally { try { unlinkSync(temporary); } catch { /* already published */ } }
  return output;
}
