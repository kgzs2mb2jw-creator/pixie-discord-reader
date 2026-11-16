# Shared Trueo/Pixie flow

## What was reconciled

Trueo's 2026-11-04 SOV runtime evidence is based on Pixie commit `f9dff9a9143992d2127265b0b40237ea6497a160`. Its five changed modules and six tests were already present, uncommitted, in this checkout. They were preserved and reviewed rather than replaced. The shared base CLI remains compatible with Trueo's narrowly scoped collection-only profile; that exception applies only to its exact application/server pair, never Pixie.

This bridge adds portable `pack` functionality based on Trueo's tested exporter, with no hard-coded Mac paths or Trueo target requirement. Pixie's existing privacy/deletion/retention requirements are unchanged. No approvals or content canary are fabricated, and no live config, credential, bot role or remote deployment is changed.

## Collection and storage

1. Team installs the correct bot and grants the appropriate existing role/channel access; the software never changes permissions.
2. Operator approves the inventory, Tickets v2 open-ticket rules, content canary, storage and deployment for that specific server. Codex's separate credential-use hold remains enforced.
3. Set `preserveRawMessages: true` **before** the first desired raw collection. Disabled example templates show this setting; existing private configs are not edited by the bridge. Omitted setting retains legacy normalization.
4. First `pull --start ISO` freezes its end at invocation. Subsequent on-demand `pull` catches up each source's own successful checkpoint; not a rolling-hour limit. Interrupted runs use `resume --run UUID`.
5. Unique `(guild,source,message)` rows and page/cursor transactions avoid duplicates and skipped failed pages. Completed incremental run membership excludes overlap-only messages. A new guild/time index accelerates bounded cached queries; index construction on a large existing database needs disk/time headroom.
6. Optional `pack --run UUID --out /private/data/archives/UNIQUE` writes channel/UTC-month gzip JSONL shards, then verifies decompressed byte hashes, line counts, compressed hashes and total run membership. The final `manifest.json` marks completion. Partial/data-purged/non-raw runs cannot be certified this way.
7. Search/read locally or decompress only relevant shards. Optional team-authorized SOV publication is a **separate reviewed copy**, followed by hashes/counts verification. No raw publisher, automatic upload, SQLite sync or server-to-server copying is added. Source and audit evidence can be saved in SOV without uploading messages.

Examples:

```sh
node src/cli.mjs pull --config /private/reader/config.local.json --start 2026-10-01T00:00:00Z
node src/cli.mjs pull --config /private/reader/config.local.json
node src/cli.mjs pack --config /private/reader/config.local.json --run RUN_UUID --out /private/reader/data/archives/UNIQUE
```

The scoped Mac launcher also supports `pack`, and local/default-local search no longer retrieves credentials or makes application preflight requests. Normal data-access/deployment/ticket gates still apply. Native/auto search and collection still require explicit Codex credential authorization. Grok can use the same repository's base CLI with its separately approved environment; this does not establish a remote connection or shared process/database.

## Fidelity and operational limits

- Raw means the received message's JSON fields/text, not original HTTP bytes or every message ever sent. Cross-source nested quoted bodies and forwarded snapshots without independent source proof are omitted and flagged. Media is metadata/URLs only, never downloaded.
- SQLite contains latest observations; packing an old run reads the current stored versions of its member IDs. Keep the original immutable archive for exact prior evidence. A subsequent normalized/native-search observation can cause raw fidelity rejection; recollect before packing, do not relabel it raw.
- Cache scope is re-evaluated under current configuration but not live-verified by offline `pack`. Unknown/stale ticket rules remain denied; changed source scope rejects the bundle rather than quietly dropping records.
- Validated CLI configs default to 1000ms between transport starts, including concurrent REST buckets within a client. Discord cooldowns can be longer. Low-level injected fixture clients can opt out; no multi-client/cross-host coordination exists. Keep one authoritative collector per server and serialize use.
- `pack` is optional, not on every pull. JSONL.gz is the sole archival body format; no redundant CSV/Markdown or SQLite copies in SOV. The private SQLite store still grows as the working cache, so compression does not replace working-disk planning. Disk headroom checks use filesystem free space, not a storage counter.
- Review unresolved audit findings before production, especially re-ingestion after purge and large archive discovery. No background schedule, zero-loss, legal approval or production readiness is implied.

## 2026-11-16 follow-up

The [complete update map](TRUEO-UPDATES-2026-11-16.md) records the later Docker
analysis process and the scoped Pixie port. Use [the isolated launcher](../isolated-analysis/README.md)
for raw-message analysis, not desktop message ingestion. Collection still stays
on its authorized host; Docker analysis has separate Pixie model authentication.
