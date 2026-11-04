# Authorized setup (not performed by the build)

1. **App ownership:** team creates/owns a separate Discord bot application. Test first in the user-selected separate server (`1480800659451154554`); Pixie production (`1483585682621337825`) is a later separate approval. Do not reuse the vendor's app ID, aki-bot token or a personal Discord account.
2. **Roles and effective access:** request View Channel + Read Message History (`66560`) and enable Message Content in the actual Developer Portal. The team must assign the appropriate approved server role/channel/ticket access; invitation bits do not assign that role or prove access. No Administrator, management powers, members/presence intent, voice connection, DMs or ticket actions are needed. Ordinary inherited chat privileges from a normal/Verified role can be accepted with explicit `allowPostingPermissions: true`: the client remains GET-only and reports warnings, while management/Admin remain blocked. Do not demand server permission changes just to remove this collector-side filter, and never change roles/overwrites automatically.
3. **Runtime/host:** the user selected this Mac for testing. Its bundled Node 24.19.0 passed offline tests; local APFS storage and FileVault On were verified. No always-on service is needed for on-demand pulls. A future box deployment needs its own runtime, persistence and encryption checks; Grok's earlier CLI-access report is not deployment verification.
4. **Storage/privacy:** choose a dedicated mode-0700 data directory outside the repo/SOV, on verified encrypted persistent local storage. Verify encryption/access for exports/backups too. SQLite itself is NOT encrypted. Confirm purpose, assistant processing, privacy notice/contact and retention/deletion. Shared same-user agents are one trust boundary even on encrypted disk. Config booleans are operator attestations, not automated encryption/policy certification.
5. **Configuration:** copy `examples/config.example.json` outside the repo, set real paths, approval fields, retention policy and source/ticket rules. Config may contain private canary text/IDs; don't commit it. Populate exclusions with closed-ticket transcript/log destinations and any team-denied sources. Live operations reject disabled/unchecked gates.
6. **Token:** provision `DISCORD_BOT_TOKEN` using host secrets/a protected service environment. No token arguments, logging, git/SOV or pasted chat values. The CLI never requests a personal-account token.
7. **Inventory:** run `inventory`, inspect unsafe permissions, forbidden archive/source errors and expected-source omissions. Compare the generated list with the team's intended channel list and ticket inventory, then set `inventoryReviewed`/expected IDs. A bot cannot prove it has found sources it has never been allowed to see. `doctor` is offline only; it can create an empty local DB, not verify live readiness.
8. **Message Content canary:** set a team-approved ordinary user message with exact text, no bot mention, in a permitted general text source. `verify-content` checks application flags and actual returned text; it must pass before content commands. Do not use a bot-authored/DM/mention exception as the test.
9. **Initial history:** select `initialBackfillStart` or pass `pull --start ISO` once. Later `pull` invocations reuse completed source checkpoints and stop at the new request time, with no one-hour cutoff or default timer.
10. **Pilot:** use a small agreed window, compare complete eligible ID sets to an independent team export/second pass, test missing access, interruption/resume and backup restore. Measure source-discovery and request/latency/disk costs. Only then approve real recurring use.

## Tickets v2 configuration

Read public docs yourself; don't ask the user to explain the product. Private server settings still need authorized inspection. Visit the existing dashboard > Pixie Chess > Panels for **each** panel's mode, routing/awaiting/overflow categories, transcript destination and claim visibility. Compare against Tickets > Any Panel, with text/label filters cleared and “Only Show Unclaimed & My Tickets” OFF, using a team account with the intended access. No private dashboard endpoints are used by this collector.

- **Channel panels:** populate every open/awaiting/overflow category ID. Only set `categoriesContainOnlyOpenTickets=true` after the team verifies that category membership positively establishes open state. Otherwise use the explicit open/closed snapshot.
- **Thread panels:** populate parent IDs and ensure the bot is explicitly a member of all approved existing/new private tickets. **Do not treat auto-archive/lock as closed.** Supply a fresh metadata-only `ticketRules.snapshotFile` with `capturedAt`, `openSourceIds` and optional explicit `closedSourceIds`, derived through an approved team workflow. Unknown IDs and stale snapshots remain unknown/partial, never guessed.
- Snapshot-backed ticket collection requires that snapshot to be refreshed within the configured age; this repo does not fabricate a Tickets cross-bot status API or scrape its private dashboard. If hourly open-only thread collection is desired, an approved fresh status source is a genuine remaining live integration requirement.
- Test channel claiming/unclaim/transfer and panel/category moves, thread membership/reopen transitions, old/new tickets, overflow/awaiting and transcript exclusions. Do not assign a broad write-capable support role merely to gain visibility.

Official sources: [panels](https://docs.tickets.bot/dashboard/ticket-panels), [threads](https://docs.tickets.bot/dashboard/settings/thread-mode), [claiming](https://docs.tickets.bot/dashboard/settings/claiming-tickets), [open list](https://docs.tickets.bot/dashboard/tickets), [Discord permissions](https://docs.discord.com/developers/topics/permissions), [Message Content](https://support-dev.discord.com/hc/en-us/articles/6207308062871-What-are-Privileged-Intents).


## Separate test server selected

`allowPostingPermissions: true` accepts ordinary inherited posting/reaction/thread-creation privileges with warnings. The collector remains GET-only; management/Admin are still blocked. It was initially used in the test profile; on 2026-11-04 the user requested the Trueo-equivalent fix for Pixie, so both local Pixie profiles now have that collector-only setting enabled. It is not a Discord permission change, a credential authorization, or a waiver of deployment gates. Both profiles remain disabled for deployment and `codexCredentialUseApproved` is false.

The user provided test server **1480800659451154554** and reader application **1561958581408899144**. `examples/config.test.example.json` is an isolated disabled template for that target, with a distinct data-directory placeholder and empty source inventory. Copy it to the chosen host's private configuration location, choose/verify its actual encrypted persistent path, and fill only observed/approved settings. Nothing in this template activates collection or configures Pixie production (1483585682621337825).

The `applicationId` guard checks the token's application response before the content canary. No token value is in the template. Do not send it in chat or save it in SOV/git. This Mac is the selected test host; the Grok box is not deployed.

### Local test credential entry

After the private configuration directory is prepared, run the following **yourself** in an interactive terminal from the checkout (do not paste the token into chat):

```sh
/bin/zsh -f scripts/set-local-test-token.zsh
```

The script reads silently and saves a mode-0600 credential under `~/Library/Application Support/Pixie Reader/test-1480800659451154554/`, outside Git/SOV. It refuses noninteractive input and overwrites, does not use token process arguments, and does not start the collector. The eventual launcher must load this credential into `DISCORD_BOT_TOKEN` without displaying it. Same-user processes can still access it; FileVault protects data at rest, not against other agents running as this user. The actual config remains disabled until the remaining privacy/access and canary setup is approved.
