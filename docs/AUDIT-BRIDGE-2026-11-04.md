# Pixie Reader — Trueo flow bridge audit

> Historical review. See the [changelog](../CHANGELOG.md) and [current setup](SETUP.md) for later changes.

**Date:** 2026-11-04
**Scope:** reconciliation with Trueo's working pull/store/archive flow; review-ready code, not production certification.
**Constraints:** No credential/token read, Keychain call, authenticated Discord request, live message access, permission change, SOV raw-message upload, or production DB/checkpoint change. All collection/export evidence is synthetic and disposable.

## Executive result

The shared flow is now implemented end-to-end: paced fixed-origin GET collection → transactional SQLite page/cursor commit → source-specific checkpoint → optional raw-preserving archive → streamed gzip JSONL verification → completion manifest. Pixie remains independently scoped from Trueo. The normal CLI preserves Pixie privacy/deletion/retention requirements; only the exact Trueo app/server pair may use its explicit collection-only exception.

Trueo's five source changes matched the uncommitted Pixie changes byte-for-byte and were preserved. The bridge adds a portable packer, corrects raw nested-reference handling, closes two audit findings (storage accounting and signal-handler cleanup), removes credential loading for local search, and makes transport pacing apply across concurrent REST buckets. Three material findings remain and are documented below; they are **not silently fixed**.

## Remaining findings

### P2 — Purge can be undone by ordinary overlap

A purge deletes current cache rows but writes no suppression/tombstone. The next incremental pull re-fetches the 60-second overlap and upserts an acknowledged-purged message into cache (while correctly keeping it out of the new run's delta membership). This is a privacy/retention defect, not message loss. Do not represent purge as durable source erasure; remove/disable the bot or source and delete external copies if erasure is required.

Evidence: `PROBE-EVIDENCE.json` F1: purge count 0 → next cache count 1, new-run delta 0.

### P2 — Large archived-thread discovery restarts under a low budget

Archive discovery is not resumable. With 20 synthetic archived pages, a 10-request budget exhausts after 4 archive pages and no history collection; a resumed collection repeats discovery from cursor null and reaches the same stop. Reporting is honestly partial, but large inventories may make no collection progress. Increase budget or improve discovery cursor persistence; do not bypass end-access verification.

Evidence: `PROBE-EVIDENCE.json` F3: both attempts 4 discovery pages, first cursor null, zero history calls.

### P2 — Narrow-source pulls over-discover archives

A one-channel synthetic pull still made 76 archive calls, 72 outside the selected channel. Both start and end discovery are global. Correctness is unaffected. Scope archive traversal by selected sources/read links where possible. Do not infer missing sources from a narrowed discovery pass. Both `message_range(guild,source,created,id_key)` and `message_time(guild,created,id_key)` indexes already exist; the measured selected-source query used `message_time`. This is not evidence of a missing source/time index.

Evidence: `PROBE-EVIDENCE.json` I1; benchmark query plans.

## Corrections and verified fixes

| Finding | Resolution |
|---|---|
| Raw export absent in Pixie | Portable `pack` reproduces channel/month gzip JSONL, decompressed byte/hash/count checks, compressed SHA256, total-run-membership check and final manifest. It refuses partial/purged/non-raw runs, changed source scope, overwrite and path/symlink escape. It requires Pixie's normal privacy/deletion/retention gates. |
| Raw nested cross-source leak | Every nested `referenced_message` is checked; a cross-source quote is omitted and flagged. Forwarded `message_snapshots` are omitted and flagged because source approval cannot be proven. Legacy normalization also no longer copies snapshots. |
| Direct read downgraded raw fidelity | With `preserveRawMessages`, direct reads/context retain raw fields so they cannot overwrite an archive member with a normalized record and later fail packing. |
| Storage metric omitted WAL/SHM | `bytes` is retained as main-file compatibility; `mainBytes`, `walBytes`, `shmBytes`, and `totalSqliteBytes` are explicit. |
| Busy lock leaked signal listeners | Lock acquisition moved inside the outer cleanup; repeated embedded failures add zero listeners. |
| Local search required credential approval | Explicit/default-local search needs no credential or application preflight; native/auto remain held. Data/deployment/ticket gates remain enforced. |
| Pacing was per REST bucket | A transport-start mutex enforces 1000 ms default spacing across concurrent buckets within one client. REST cooldowns remain additional. |
| Index migration was absent | `(guild,created,id_key)` is created idempotently on open and benchmark plans use it; 100k records indexed in ~63 ms in the synthetic run. Index-build time/disk headroom on a real large store remain operator concerns. |
| Trueo-only policy could not use shared base | Exact app/server-scoped collection-only exception added; all other identities keep Pixie privacy/deletion/retention requirements. Trueo remains separate. |

## Verification

- **97/97** baseline tests pass in the working tree and clean offline install; no failed/skipped.
- **16/16** focused checks: 8 adversarial/regression probes + 8 scoped-launcher scenarios. Two prior defects are now fix assertions; F1/F3/I1 remain reproduction evidence.
- Node 24.22.1, offline network block, syntax checks and both zsh scripts pass.
- Coverage: **97.41% lines, 81.34% branches, 89.71% functions** across source/entry scripts.
- Synthetic benchmarks (single local runs, warm cache, not Discord throughput):

| Workload | 20k | 100k |
|---|---:|---:|
| Raw ingest | 283.59 ms | 1,416.24 ms |
| Guild/time query plan | `message_time` | `message_time` |
| Verified gzip pack | 388.93 ms / 437 KB compressed | 1,480.73 ms / 2.16 MB compressed |
| Backup | 83.74 ms | 399.77 ms |
| Peak RSS | 103,808 KiB | 138,544 KiB |

- Clean install reused all 10 locked packages from the local store, downloaded zero, with lifecycle scripts disabled.
- Trueo SOV archive read verification: 35 gzip shards, 2,655 records, hashes/counts valid, zero duplicate `(guild,source,message)` keys. No message bodies were printed or copied.

## Operational boundaries

- Pull is on demand and catches up from source checkpoints; it is not limited to one hour. First pull needs an initial start. Large runs remain bounded by request/time budgets and resume semantics.
- Pack does not replace the working SQLite cache. Archive failures can leave shards without a manifest; only the manifest certifies completion. Keep one authoritative collector per server; local/Grok databases and checkpoints are not synchronized.
- Raw fields are current received API JSON, not original HTTP bytes; media is metadata/URL only. Packing an old run reads current stored versions of member IDs. Edits/reactions/deletions are not versioned.
- Current cached policy is re-evaluated offline at pack time, but no live permission/access check occurs. Unknown/closed/unsafe sources are excluded; scope changes reject packing rather than silently dropping run members.
- No cross-host rate coordinator, scheduler, automatic upload, permission change or zero-loss guarantee. Discord may rate-limit; pacing is protective, not a ban guarantee.
- The credential hold remains in force. Production install/access/canary/ticket inventory/storage policy remain team decisions after installation.
