# Operator setup

1. **Choose the bot and server.** For the existing Pixie production application
   and guild, use [the Pixie collection-only example](../examples/config.pixie-collection-only.example.json).
   It pins both identities. The [test profile](../examples/config.test.example.json)
   targets a separate guild. For a different app or guild, start from the
   [standard example](../examples/config.example.json), set both IDs and use
   the standard checks below.
2. **Install the application and assign the server role.** A Discord server
   manager installs the intended bot and grants the team-approved role(s).
   Effective View Channel and Read Message History are required. Enable
   Message Content for the bot application in the Discord Developer Portal.
   Review the effective role/channel permissions and any approval requirements
   shown in the portal. Only the team can change Discord access.
3. **Prepare the host.** Install the pinned runtime and dependencies from the
   [README](../README.md). Use one authoritative collector per guild. Copy the
   example to a private config file (mode 0600) outside the checkout. Set an
   absolute `dataDir` on verified persistent encrypted local storage with a
   private (0700), owned, nonsymlink directory. SQLite and exported bundles rely
   on the host's at-rest protection.
4. **Provision the secret.** The portable CLI takes `DISCORD_BOT_TOKEN` through
   its process environment. Use the host's secret mechanism. The optional
   [Mac launcher](LOCAL-ACCESS.md) retrieves the dedicated Pixie credential.
   Avoid placing tokens in command arguments, config files, chat or Git.
5. **Activate and verify.** After checking disk persistence and encryption, set
   the matching deployment attestations and enable the profile. Run `doctor`
   for local checks, `inventory` for discovery and `verify-content` for an actual
   content sample. Then run a bounded pilot and compare eligible source and
   message IDs against an independent authorized view. Review partial coverage
   and permissions before the first routine `pull`.

## Profile-specific requirements

**Pixie production** uses [automatic checks](PIXIE-COLLECTION-ONLY.md). Choose
exclusions for any out-of-scope parents or sources. Accessible forum posts and
private threads can be discovered with the bot's existing permissions. A
successful content sample confirms sampled delivery. Check the run report for
per-source coverage.

**Standard profiles**, including the supplied test example, require the
deployment/access/privacy attestations, reviewed source inventory and ticket
rules, plus an exact-content canary using a team-approved ordinary user message
without a bot mention. Keep the canary and private rules in the operator config.
Use `allowPostingPermissions: true` only if ordinary inherited posting
privileges are expected. Standard mode continues to reject moderation,
management and Administrator access.

## Tickets v2 and feedback forums

Confirm each panel's actual routing and intended scope with a server manager.
Channel-based panels may route to several categories. Private-thread panels
need access under their support parent. The standard profile can use explicit
open/closed rules or a fresh reviewed ticket snapshot. Production collection
records visible threads and access, while ticket status uses separate evidence.
Ticket titles can change, and Discord archiving alone does not establish closure.

A forum is a container. Its posts and replies are retrieved as child threads.
Verify both current and historical posts with the inventory coverage before
using the forum as a complete source. See the
[coverage checklist](RUNBOOK.md#coverage-and-reconciliation).
