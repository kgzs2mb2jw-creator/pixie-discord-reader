# Changelog

## Handoff update — 15 December 2026

### Collection

- On-demand `pull` catches up each source through the requested end time.
  SQLite deduplicates messages and commits fetched pages alongside their cursors.
  Use `resume --run UUID` to continue a partial run.
- Pixie production has an explicit `pixie-collection-only-v1` mode with live
  inventory and a bounded message-content check. It replaces manual source
  inventory, ticket snapshots, preselected canary and legacy privacy form fields
  in this mode. Storage activation, identity and retrieval checks still apply.
- Ticket discovery reconciles guild active threads with channel-scoped search
  where existing permissions allow. This catches private and renamed ticket
  threads that a guild-only pass may miss. Archive discovery includes readable
  forum posts and private threads where permitted.
- The Mac adapter reuses the dedicated Pixie credential without a separate
  software approval flag. The supplied test and production profiles keep their
  configs, databases and checkpoints separate.

### Storage and analysis

- The [Trueo bridge](docs/TRUEO-BRIDGE.md) added request pacing and verified
  channel/month gzip bundles with hashes, counts and a completion manifest.
- The [Docker analyser](isolated-analysis/README.md) verifies bundle scope and
  integrity before processing. It supports local ticket and community statistics,
  verification of external CSV exports, multi-capture analysis and optional
  model-assisted review. Some community study commands reproduce fixed historical
  windows documented in their reports.
- A separate private copy to SOV remains an operator step. Use manifest hashes,
  source/message IDs and time ranges to reconcile archived coverage.

### Upgrading

Read [setup](docs/SETUP.md) and the [runbook](docs/RUNBOOK.md). Back up an existing
SQLite store before changing versions. The shipped collector still uses schema
version 1. Existing configs keep their selected mode. Enable raw preservation
before any new collection you intend to package with `pack`. Refresh inventory
after changing roles or source scope.

### Verification

- A clean checkout passed the syntax checks, 117 Node tests and 74 Python tests.
- A fresh Docker build passed the synthetic isolation smoke test, including
  archive corruption rejection and the broker's provider TLS check. The test
  used no Discord data, bot credential, model login or inference.

### Known limits

Ticket lifecycle state and outstanding work require their own evidence.
Archive discovery may repeat after a low-budget run, and Discord can omit
previously seen sources. A local purge can be undone by a later fetch while the
message remains readable at its source. See the
[bridge audit](docs/AUDIT-BRIDGE-2026-11-04.md) for the measured failure modes.

## Earlier implementation and review

- [Initial acceptance matrix](docs/ACCEPTANCE.md)
- [Collector audit and fixes](docs/AUDIT-2026-11-04.md)
- [Docker and shared-flow bridge](docs/TRUEO-UPDATES-2026-11-16.md)
