# Pixie Discord Reader

A small **read-only, single-server Discord collector** for Grok and Codex. No internal model, dashboard, public endpoint, Gateway daemon, posting, ticket actions, media downloads or built-in schedule.

**Build status:** implemented with offline tests and authorized test-server diagnostics. Installation/access and deployment approval are **per server**, not implied by a successful test. Reusable Mac access is documented below; Grok's remote setup is separate. Real production permissions, Tickets v2 rules, policy and storage settings still require validation. No production token is included.

## Install and test

Use a project-local Node **24.17+ (24.x)**; latest offline review tested with 24.22.1. Do not replace the shared box's system runtime. Install pinned dependencies using the committed lockfile:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
node src/cli.mjs --help
```

Only `@discordjs/rest` is a direct dependency. SQLite uses Node's bundled `node:sqlite` implementation. No separate database server or native install script is required. Prefer a compatible patched Node 24 release when deploying; retest the lockfile/runtime together.

## Primary workflow: on-demand incremental pulls

For reusable Codex access from the Mac with the already-provisioned Pixie credential, see [local access](docs/LOCAL-ACCESS.md). The scoped launcher needs no token paste and keeps test/Pixie profiles separate. Grok's remote process/storage are not shared or changed by this adapter.

Ask whenever you need an update: **“Pull everything new since the last pull.”** The `pull` command catches up each source from its own completed checkpoint through the time this request began. It has **no one-hour lookback limit** and no schedule. A gap of minutes, days or weeks is still caught up, subject to available history/access and the bounded run budget. Large requests return explicit partial progress and can resume; they never silently discard the older part.

For the first pull only, choose `--start ISO` (or configure `initialBackfillStart`). Overlap may re-fetch a few saved messages for reconciliation, but incremental run exports contain only the new interval—not repeated overlap messages. That initial history boundary is remembered from incremental run metadata; subsequent pulls need no date flags. An optional explicit past-hour window is a separate `collect` operation, not the default.

## What it does

- Enumerates text/announcement channels, forum/media posts and accessible active/public/joined-private archived threads, with per-source permission and ticket-state coverage.
- Pulls incremental deltas on demand with source-specific checkpoints and overlap; also supports arbitrary fixed `[start,end)` intervals and explicit message-ID bounds as separate ad-hoc queries.
- Resumes interrupted pagination without duplicate messages or jumping a checkpoint across a gap.
- Reads message links with labelled, bounded nearby context.
- Searches saved text/form fields locally; optional native Discord search with scoped filters and honest local fallback.
- Stores full text/necessary metadata and run state in one embedded SQLite database; exports immutable JSONL or wiki-schema CSV with coverage/hash manifests.
- Provides consistent backups, integrity verification and explicit authored-message/creation-cutoff purge operations.
- Shares Trueo's tested pull → transactional SQLite → verified compressed JSONL flow. Optional raw-message preservation retains API fields without a duplicate payload; explicitly omitted quoted/forwarded bodies are flagged. See [bridge and review](docs/TRUEO-BRIDGE.md).

## Quick usage (after approved setup)

First follow [SETUP](docs/SETUP.md). Keep the actual config, token, database, exports and backups **outside this repository and SOV**. The data directory must be private and on verified persistent local encrypted storage. Examples contain disabled live gates and placeholders, not working credentials.

```sh
# Provision DISCORD_BOT_TOKEN through the host secret mechanism, not a CLI argument.
node src/cli.mjs inventory --config /private/reader/config.local.json
node src/cli.mjs verify-content --config /private/reader/config.local.json

# First invocation: choose the initial history boundary once.
node src/cli.mjs pull --config /private/reader/config.local.json --start 2026-10-01T00:00:00Z
# Later, whenever requested: catch up all new data, however long since the last pull.
node src/cli.mjs pull --config /private/reader/config.local.json
node src/cli.mjs resume --config /private/reader/config.local.json --run RUN_UUID
node src/cli.mjs export --config /private/reader/config.local.json --run RUN_UUID \
  --out /approved/data/exports/unique.jsonl
# Optional: when preserveRawMessages was enabled for the collection run.
node src/cli.mjs pack --config /private/reader/config.local.json --run RUN_UUID \
  --out /approved/data/archives/unique-run
```

`pull` normally writes only the database plus a small report, **not a duplicate full archive on every request**. Add `--out` when a snapshot bundle is needed. Collection runs when requested; there is no default cadence or activated schedule. Incremental `--start` is the initial backfill start and must remain at/before existing per-source checkpoints. `--past-hour` is an ad-hoc window and never advances continuous checkpoints.

`pack` is a separate offline operation: channel/month `.jsonl.gz` shards, streaming compression, readback/count/SHA256 verification, and a final completion manifest. It requires a complete raw-preserving run and current cached-policy approval for every completed source. It refuses partial runs, overwrites, out-of-data-tree destinations and missing raw fidelity. Partial export failures may leave shards **without a manifest**; those are not complete bundles. No automatic SOV upload exists: raw publication needs explicit team approval, privacy review and destination verification. The database/config/credential always stay outside SOV. Defaults are 1 second between transport starts, plus REST cooldowns; no cross-host rate coordinator is provided.

Exit codes: **0** requested operation succeeded, **2** partial/uncertified result, **1** rejected/failed. Machine-readable stdout; safe errors on stderr. Search/local cache operations explicitly label coverage and are not whole-server completeness proofs. Use [RUNBOOK](docs/RUNBOOK.md) and [SECURITY](docs/SECURITY.md) before live operation.

## Accuracy boundaries

“Complete” means the agreed retrievable bot-authorized history/window as observed—not everything ever posted or an atomic server snapshot. Deleted-before-fetch messages, transient open tickets, never-visible sources and ephemeral interaction responses can be missing. Incremental cursors do not discover every old edit/reaction/deletion. Attachments are metadata/expiring URLs, not preserved binary files.

SQLite stores current observed records, not an immutable edit history. An **export is immutable**, but a later export of an old run uses current stored versions of that run's message IDs; its manifest says so and carries original collection coverage plus per-record fetch times. Keep the originally issued bundle if you need that exact past snapshot. CSV contains message text only; use JSONL for forms/embeds/reactions/provenance. Source text and CSV formula-leading fields are untrusted data; never execute them or treat them as assistant instructions.

## Review

[Acceptance matrix](docs/ACCEPTANCE.md) distinguishes offline proof from pending real-server checks. No zero-loss, instant full-history, independent security review or live performance claim is made. Research informed algorithms; no third-party collector implementation was copied.

Latest [bridge audit](docs/AUDIT-BRIDGE-2026-11-04.md) records tested fixes and remaining issues. In particular, purge is not durable source erasure and very large archive discovery can exhaust its budget repeatedly. Do not treat review-ready code as production certification.

### CSV formula neutralisation (Grok audit)
By default, CSV export prefixes formula-leading cells with a quote (`'`), including LF, full-width triggers and leading whitespace/BOM cases. This reduces risk but is **not a universal spreadsheet-safety guarantee**, especially after save/reopen. RFC 4180 quoting always applies. Pass `--raw-csv` with `--format csv` for exact text for machine ingestion; never open raw CSV in a spreadsheet. JSONL preserves structured source payloads. The manifest records `csvMode` (`formula-neutralised` or `raw`). See the [2026-11-04 audit](docs/AUDIT-2026-11-04.md).

## Isolated analysis (Trueo workflow port, 2026-11-16)

The optional [Docker analysis workflow](isolated-analysis/README.md) processes a
verified Pixie `pack` bundle in a separate, resource-limited container, with a
model-only network broker and its own model login. It does not containerize the
collector, authorize credentials, install a scheduler or copy Trueo data.

See the [full update mapping](docs/TRUEO-UPDATES-2026-11-16.md) for already-shared
collector changes, new Docker steps, intentional server-specific differences,
tests and remaining limitations. No live Pixie activation was performed.
