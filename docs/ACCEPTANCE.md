# Acceptance and verification status

> Historical review. See the [changelog](../CHANGELOG.md) and [current setup](SETUP.md) for later changes.

This is a **fixture-tested initial implementation, not a live-certified Discord deployment**. No production token, live messages, box runtime/persistence/encryption or actual Tickets v2 settings were used. Code review here is a self-review, not independent Grok/security approval.

## Recorded build checks (2026-10-20, Melbourne)

- Node 24.19.0, bundled SQLite 3.53.3, pinned @discordjs/rest 2.6.3.
- `pnpm check`: passed; 35 offline tests passed, 0 failures.
- Node source coverage: 94.33% lines, 75.18% branches, 86.25% functions. Coverage is not a correctness or live-access proof.
- Production advisory query: 10 packages checked, 0 known advisories returned at check time; not a full supply-chain/security audit.
- Clean temporary checkout installed from the frozen lockfile/offline local package cache with lifecycle scripts disabled and passed the test suite (repeated after final changes).

## On-demand workflow correction

The primary command is now `pull`: per-source checkpoint catch-up through the request time, on demand, with no one-hour lookback or schedule. The first history boundary is supplied once/configured and then reused from incremental run metadata. Additional fixtures prove first-run explicit start, multi-day catch-up, saved bootstrap/source filters and newly visible source backfill. CLI checks also reject mixing `pull` with a rolling-hour query. An overlap fixture verifies that refreshed old records do not reappear as new messages in incremental exports. Current suite: **40 passing offline tests**; the earlier coverage figures above describe the original 35-test build, not a fresh coverage measurement for this update.

## Automated checks

Run `pnpm check` and `pnpm test`. Tests use temporary synthetic SQLite data and in-process mock APIs; the real pinned REST adapter is also exercised against a fake fetch response to verify fixed-origin GET/Bot headers/redirect handling without network access.

| Requirement group | Implemented/checks | Still needs actual access or operator work |
| --- | --- | --- |
| R01/R16 single-server read-only boundary | Fixed server/GET routes, Bot identity, link validation, no arbitrary fetch, inherited permission evaluation, token-safe failures and disabled deployment gates | Team-owned app/install/permissions, ordinary-member canary and actual portal eligibility |
| R02/R03 discovery/tickets | Active/archive pagination, separate public timestamp/private ID cursors, source dedup, expected inventory gaps, category exclusions through child threads, open category/fresh explicit ticket snapshot rules | Real panel modes/routing/claims/reopen/old/new membership, team inventory; approved fresh thread-state source |
| R04/R05/R06 reads/ranges | Direct read/labelled context; >3-page eligible-ID set equality, same-millisecond large IDs, exact interval edges, full Unicode/forms and finite backward pagination | Independent actual-server ID-set reconciliation under concurrent edits/access changes |
| R07/R11/R12 progress and completeness | Atomic page/cursor transactions, interruption/resume, no duplicate replay, per-source checkpoints, separate ad-hoc/continuous ranges, end-state promotion, changed-access reset and partial manifests | Missed-hour live behavior; transient content is inherently not lossless |
| R08/R09/R10 search/records/exports | Literal local form-text search, actual scanned counts/scan cap, native scoped results/fallback, reaction omission warning, JSONL/CSV round trips, hashes and no-overwrite publication | Real search availability/indexing, real five-field wiki CSV ingest fixture; original source authorship/state accuracy |
| R13/R14 efficiency/failures | Single writer/serial REST scheduling, bounded attempts/time/memory, full cooldown/budget pauses, 401 stop, 403 no retry, disk headroom, failed transaction rollback, lock and export-timeout cleanup | Source-count/latency/throughput/host-failure measurements. Initial network concurrency deliberately fixed at 1; tune only after pilot evidence |
| R15 current observations | Current payload upserts and explicit fetched/ticket observations; direct current evidence refresh | No automatic old-edit/deletion/reaction monitoring, no versioned history; explicit bounded re-pulls provide reconciliation |
| R17/R18 lifecycle/recovery | Operator approval gates, private paths, consistent backup/integrity/restore check, confirmed authored-message/creation-cutoff purge, encryption/privacy runbook | Verify real encryption, retention/copy expiry, full privacy/deletion process and off-host backup. Purge does not certify external copies/other people's quotes |
| R19/R20 host/hourly use | CLI, runtime/lockfile, examples, one-shot bounded invocation, setup/revoke/restore runbook. No scheduler or public endpoint | Actual Grok/box Codex smoke test, persistent encrypted box volume and separately approved schedule |

## Test-group mapping

T01–T03 and T05–T08 have offline fixture coverage for implemented logic. T04 has category/snapshot/membership **classification fixtures only**, not live Tickets validation. T09 is **pending live pilot/benchmark**, not satisfied by local test timings. T10 has safety gates/path tests and documentation; team/privacy/encryption/retention confirmation remains **pending**. A simulated transaction write error is not a physical disk-full/power-loss test; those remain host validation.

## Deliberate minimal choices

- Serial network work/one writer, not parallel server-wide export processes.
- Node's embedded SQLite, not a database server/native install dependency.
- Literal local scan, not a full-text/embedding service.
- Current observed message records; optional immutable export bundles, not automatic duplicate hourly archives or every edit version.
- Configurable category rules or explicit fresh status snapshots; no invented generic Tickets API or private dashboard scraping.
- Operator-run retention/backup/purge, no secretly activated schedules. Filesystem/host encryption is verified during deployment, not falsely provided by bare SQLite.

These are transparent implementation boundaries; they are not claims that the pending live gates are complete.
