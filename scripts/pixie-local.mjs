#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { localRequest, localProfile, validateLocalProfile, localCredential, needsCredential, verifyLocalApplication, checkLocalAccess, saveLocalResult } from '../src/local-access.mjs';
import { main, options } from '../src/cli.mjs';
import { assertLive, Budget, errorResult } from '../src/core.mjs';
import { DiscordReader } from '../src/discord.mjs';

export async function runLocal(argv = process.argv.slice(2)) {
  // Never reuse a token inherited from another app/job.
  delete process.env.DISCORD_BOT_TOKEN; delete process.env.PIXIE_CREDENTIAL_SOURCE;
  let profile, source = 'not-loaded';
  try {
    const request = localRequest(argv); profile = localProfile(request.profile);
    if (request.command === '--help') {
      console.log('Pixie Reader reusable local launcher\nUsage: pixie-reader.zsh [--profile pixie|test] COMMAND [arguments]\nDefault profile: pixie (1483585682621337825). Test profile: 1480800659451154554.\nCommands: check, doctor, inventory, verify-content, pull, collect, resume, read, search, export, pack, backup, status\ncheck: metadata only; saves a safe private result, no message reads/checkpoint changes.\nOther commands retain all existing collector approval gates. No remote database is shared.');
      return 0;
    }
    const parsed = options([request.command, ...request.args]);
    const config = validateLocalProfile(profile);
    // Check is an explicitly authorized metadata diagnostic, not full deployment.
    // Normal collector commands retain every existing approval requirement.
    if (!['check', 'doctor'].includes(request.command)) assertLive(config, { content: ['pull', 'collect', 'resume', 'read', 'search'].includes(request.command) });
    if (needsCredential(request, parsed.values)) {
      let credential = localCredential(undefined, { authorized: config.codexCredentialUseApproved === true }); source = credential.source;
      const api = new DiscordReader({ token: credential.token, guildId: profile.guildId, budget: new Budget({ maxRequests: 12, maxSeconds: 45 }) });
      if (request.command === 'check') {
        credential = undefined;
        const output = saveLocalResult(profile, await checkLocalAccess(api, config, profile), source);
        console.log(JSON.stringify(output, null, 2)); return 0;
      }
      await verifyLocalApplication(api, profile);
      process.env.DISCORD_BOT_TOKEN = credential.token; credential = undefined;
    }
    return await main([request.command, '--config', profile.configPath, ...request.args]);
  } catch (error) {
    const result = { status: 'failed', error };
    if (profile) {
      try { console.error(JSON.stringify(saveLocalResult(profile, result, source))); }
      catch { console.error(JSON.stringify({ status: 'failed', error: errorResult(error) })); }
    } else console.error(JSON.stringify({ status: 'failed', error: errorResult(error) }));
    return 1;
  } finally { delete process.env.DISCORD_BOT_TOKEN; delete process.env.PIXIE_CREDENTIAL_SOURCE; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await runLocal();
