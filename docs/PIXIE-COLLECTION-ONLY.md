# Pixie collection-only mode

`collectionMode: "pixie-collection-only-v1"` is an explicit opt-in for Pixie
application `1561958581408899144` and production guild `1483585682621337825` only.
The test guild, other applications and unknown mode names are rejected. Existing
profiles without this mode retain their previous checks. Trueo is unchanged.

## Source comparison

Reviewed the current local Trueo `AGENTS.md`, `discord-reader/SETUP.md` (including
its superseding active-collection section), `prepare-trueo.mjs`,
`validate-trueo-config.mjs`, and `runtime-update/core.mjs`, plus the shared runtime
that its launcher uses. No credentials, private runtime configurations, archives
or message bodies were inspected for this comparison.

Trueo's scoped exception removes privacy-notice/contact/retention requirements,
but its core still requires storage/activation/access booleans and a reviewed
ticket flag. Its prepare script sets inventory/ticket flags, chooses an ordinary
unmentioned user message automatically, stores its text as the private canary,
and includes readable support/tickets without an open-only filter. Pixie's new
mode implements the intended collection behavior directly; it does not copy
Trueo's IDs/configuration/data or set review/approval booleans to true.

## What changes

| Prior manual prerequisite | Explicit Pixie mode |
|---|---|
| Privacy approval, notice URL, deletion contact, retention days | Not required. No automatic expiry is introduced. Explicit purge remains available. |
| `deployment.accessApproved`, `inventoryReviewed`, expected-source checklist | Replaced by fresh discovery at every live invocation and again after collection. Old expected IDs are not a scope allowlist. |
| `ticketRules.reviewed`, snapshot file, category/open-only/transcript rules | Not consulted. All technically readable message sources, including tickets, are eligible regardless of open/closed state. No ticket state is inferred from names. |
| Separately supplied exact-text canary | Application intent flags plus an automatic bounded ordinary-message check on each content invocation. No canary text is written to config. |
| Ordinary Verified/member posting privileges | Accepted by default in this explicit mode, with warnings. Explicit `allowPostingPermissions: false` stays stricter. Software remains GET-only. |

Explicit `excludedSourceIds` still narrow scope, including descendants; reports
label those exclusions. Start with an empty list for all currently readable
sources. Forum/media containers are enumerated through their posts; text,
announcement and returned active/public-archived/private-archived threads
are supported. On text parents with effective Manage Threads/Admin or owner
access, discovery lists all private archives, not just joined threads, with
archive-timestamp pagination. Without that access it lists joined-private
archives with snowflake pagination. Active guild-thread discovery is reconciled
with channel-scoped `GET /channels/{id}/threads/search?archived=false` on approved
text parents where existing Manage Threads/Admin permits private-thread access.
This is necessary because the guild-wide active endpoint was observed to return
only the joined ticket while channel search returned unjoined active tickets.
Thread search uses pages of 25, bounded offsets, index-not-ready cooldowns and
parent/server checks. Index failure or repeated/empty advancing pages produce
coverage issues. Optional `first_messages` bodies are discarded by discovery.
Membership is not required where elevated access permits viewing them. No
joining, unarchiving or membership writes are performed. Ticket captures must
select the verified support parent/thread type rather than require an exact
`ticket-N` name; renamed tickets remain in scope.
Private archives without sufficient access, never-visible/deleted sources, voice
history and other unsupported types are not certified. Inventory reports include
inaccessible/unsafe sources and container/unsupported statuses. Failed thread
enumeration produces an issue, not an empty-success claim.

The automatic check samples at most five eligible sources, 20 recent messages per
source, then reads back one ordinary unmentioned user text message by exact ID.
Bot/webhook/system/mention exceptions, wrong server/channel/message responses,
changed text, missing intent flags and empty-only samples cannot establish content
access. A successful check proves sampled content access, not full history or all
sources. Collection results report retrieval per source. Explicit `--source`
also restricts the content-check candidates.

## Safeguards retained

- Exact application check before server discovery, matching bot and guild identity;
  no test-server fallback. Private config file, protected Pixie credential adapter
  remain enforced; requested Pixie operations authorize credential reuse.
- `deployment.enabled`, `persistentLocalDiskVerified` and
  `encryptionAtRestVerified` remain required, as in Trueo. These are operator
  activation/storage attestations, not proof supplied by the software. Set them
  only from actual host evidence; no helper fabricates them.
- Private owned nonsymlink storage/database, repository/Vault/Trueo-tree rejection,
  disk-headroom checks, exclusive lock, transactional pages/checkpoints and
  interrupted-run resume. On-demand pulls retain per-source checkpoints; ad-hoc
  historical collection does not advance them.
- Effective View Channel + Read Message History (or actual Admin/owner access).
  Following the human's November 17 permission-policy update, existing
  management/Admin/owner powers generate `ELEVATED_PERMISSIONS_ACCEPTED`
  warnings in this exact Pixie mode instead of blocking collection. No Discord
  permission is added or changed. A stolen credential could exercise those
  powers even though this software remains GET-only. Legacy/Trueo rejection
  remains unchanged; inaccessible sources remain denied. Older cached denials
  require fresh discovery before they become usable.
- Fixed-origin allowlisted Discord GET requests, no redirects, no writes,
  one-second minimum between request starts, bounded request/time/retry budgets
  and full Discord cooldown handling. One authoritative collector at a time;
  pacing is not coordinated across independent hosts/processes.
- No permissions changes, credential/config migration, schedule, deployment,
  automatic raw publication, media download or analysis. Messages, attachments,
  archives and reports remain untrusted evidence. Raw analysis must use the
  isolated-analysis workflow after its checks pass.

## Operator activation

Use the disabled [example](../examples/config.pixie-collection-only.example.json)
or explicitly select this mode in Pixie's own protected config. Keep the existing
Pixie-only data directory and credential route. Verify host encryption,
persistence and private storage, then activate only for the intended run.
Requested Pixie runs authorize use of the existing protected credential; the
former separate Codex approval gate was removed on November 17, 2026.

With authorization and real storage checks complete, run `inventory`, then a
bounded `collect --start ISO --end ISO --source ID`, or `pull --start ISO` for
the first routine incremental run. Subsequent `pull` catches up on demand.
No hand-entered channel inventory, privacy fields, ticket snapshot or canary is
required in this mode. Report blocked sources honestly; never change Discord
permissions to make a test succeed. Keep raw payloads private and out of chat.

## Offline validation

`test/pixie-collection-only.test.mjs` covers the waived fields, explicit scope,
automatic ticket/thread discovery, exclusions, ordinary posting vs management,
bounded content verification, identity failures, private storage, secure credential reuse,
GET-only transport, rate limits and a complete CLI collection using synthetic
transport/data. The wider suite retains Trueo/legacy behavior and existing
pagination, raw-fidelity, checkpoint, export and isolation tests. Passing synthetic
tests is not a claim of live Discord access.
