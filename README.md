# Pixie Discord Reader

A small **read-only, single-server Discord collector** for Grok and Codex. No internal model, dashboard, public endpoint, Gateway daemon, posting, ticket actions, media downloads or built-in schedule.

**Build status:** implemented with synthetic/offline tests. **Not installed in Discord or deployed on the Grok box.** Real permissions, Tickets v2 configuration, Message Content eligibility, encrypted/persistent storage and assistant runner access still require live validation. No production token is included.

## Install and test

Use a project-local Node **24.17+ (24.x)**; tested with 24.19.0. Do not replace the shared box's system runtime. Install pinned dependencies using the committed lockfile:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
node src/cli.mjs --help
```

Only `@discordjs/rest` is a direct dependency. SQLite uses Node's bundled `node:sqlite` implementation. No separate database server or native install script is required. Prefer a compatible patched Node 24 release when deploying; retest the lockfile/runtime together.

## What it does

- Enumerates text/announcement channels, forum/media posts and accessible active/public/joined-private archived threads, with per-source permission and ticket-state coverage.
- Collects fixed `[start,end)` intervals, the past hour, explicit message-ID bounds within a time interval, or incremental deltas with source-specific checkpoints and overlap.
- Resumes interrupted pagination without duplicate messages or jumping a checkpoint across a gap.
- Reads message links with labelled, bounded nearby context.
- Searches saved text/form fields locally; optional native Discord search with scoped filters and honest local fallback.
- Stores full text/necessary metadata and run state in one embedded SQLite database; exports immutable JSONL or wiki-schema CSV with coverage/hash manifests.
- Provides consistent backups, integrity verification and explicit authored-message/creation-cutoff purge operations.

## Quick usage (after approved setup)

First follow [SETUP](docs/SETUP.md). Keep the actual config, token, database, exports and backups **outside this repository and SOV**. The data directory must be private and on verified persistent local encrypted storage. Examples contain disabled live gates and placeholders, not working credentials.

```sh
# Provision DISCORD_BOT_TOKEN through the host secret mechanism, not a CLI argument.
node src/cli.mjs inventory --config /private/reader/config.local.json
node src/cli.mjs verify-content --config /private/reader/config.local.json

node src/cli.mjs collect --config /private/reader/config.local.json --past-hour
node src/cli.mjs collect --config /private/reader/config.local.json \
  --incremental --start 2026-10-01T00:00:00Z --end 2026-10-20T00:00:00Z
node src/cli.mjs resume --config /private/reader/config.local.json --run RUN_UUID
node src/cli.mjs export --config /private/reader/config.local.json --run RUN_UUID \
  --out /approved/data/exports/unique.jsonl
```

`collect` normally writes only the database plus a small report, **not a full export every hour**. Add `--out` when a snapshot bundle is needed. A recurring operator may invoke the same bounded incremental command later; nothing schedules it automatically. Incremental `--start` is the initial backfill start and must remain at/before existing per-source checkpoints. `--past-hour` is an ad-hoc window and never advances continuous checkpoints.

Exit codes: **0** requested operation succeeded, **2** partial/uncertified result, **1** rejected/failed. Machine-readable stdout; safe errors on stderr. Search/local cache operations explicitly label coverage and are not whole-server completeness proofs. Use [RUNBOOK](docs/RUNBOOK.md) and [SECURITY](docs/SECURITY.md) before live operation.

## Accuracy boundaries

“Complete” means the agreed retrievable bot-authorized history/window as observed—not everything ever posted or an atomic server snapshot. Deleted-before-fetch messages, transient open tickets, never-visible sources and ephemeral interaction responses can be missing. Incremental cursors do not discover every old edit/reaction/deletion. Attachments are metadata/expiring URLs, not preserved binary files.

SQLite stores current observed records, not an immutable edit history. An **export is immutable**, but a later export of an old run uses current stored versions of that run's message IDs; its manifest says so and carries original collection coverage plus per-record fetch times. Keep the originally issued bundle if you need that exact past snapshot. CSV contains message text only; use JSONL for forms/embeds/reactions/provenance. Source text and CSV formula-leading fields are untrusted data; never execute them or treat them as assistant instructions.

## Review

[Acceptance matrix](docs/ACCEPTANCE.md) distinguishes offline proof from pending real-server checks. No zero-loss, instant full-history, independent security review or live performance claim is made. Research informed algorithms; no third-party collector implementation was copied.
