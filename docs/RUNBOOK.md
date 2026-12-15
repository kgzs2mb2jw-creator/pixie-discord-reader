# Operations

Use the selected [profile setup](SETUP.md), a dedicated private encrypted data
directory and one authoritative collector per guild. The
[Pixie collection-only mode](PIXIE-COLLECTION-ONLY.md) allows existing elevated
permissions with a warning while retaining effective read checks and GET-only
transport.

## Pull and resume

**Default:** `pull --config CONFIG` collects everything new since each source's completed checkpoint through the frozen request time. No rolling-hour cutoff and no scheduled invocation. Run it after any elapsed interval. The first invocation needs `--start ISO` or config `initialBackfillStart`; the original boundary is remembered for new/failed sources. Later pulls need no start/end flags. Use `--source` to narrow the request or `--end` for an explicit stopping time; neither may create a checkpoint gap. Existing partial runs remain efficiently resumable with `resume --run UUID`; a fresh `pull` safely retries from completed source checkpoints, never treating failed work as completed.

The following `collect` options are advanced/ad-hoc alternatives, not the primary workflow:

- `collect --past-hour`: freezes the last 60 minutes using creation time; same UTC boundaries across sources. Older context is not silently mixed into this range.
- `collect --start ISO --end ISO`: bounded backfill/window. Optional repeated `--source ID` narrows scope; `--after-id`/`--before-id` are exclusive ID bounds within the time interval. ID-bounded requests are ad-hoc and cannot advance continuous checkpoints.
- `collect --incremental --start INITIAL_ISO --end FIXED_ISO`: each source starts from its completed boundary minus one-minute overlap, deduplicates, and catches up through the frozen end. Use the same initial backfill start for later invocations. New sources backfill independently. Invocation is on demand; any elapsed gap is caught up, not restricted to the last hour.
- `resume --run UUID`: resumes the same frozen run, rechecking current permissions/state. Completed valid pages aren't refetched. Known access/state changes reset affected intervals for recollection, not blind watermark advancement.
- `status --run UUID`: stored range progress; `reports/` contains the detailed per-source manifests. A partial/unknown/failed source is not a quiet or empty source.
- Request/time exhaustion or long cooldown returns partial continuation. Respect retry times; don't increase concurrency to evade limits. SIGINT/SIGTERM stop at safe boundaries and keep committed pages.

Records and page cursors commit together. A completed continuous boundary is promoted only after successful end-of-run source verification; changed sources don't advance. End discovery failure leaves the run partial and completed page state resumable. A known partial range doesn't become a global complete result because another channel succeeded.

Changing an established `pull --start` backward is rejected rather than silently skipping that requested backfill; use an explicit ad-hoc `collect --start/--end` for older history. An incremental end older than a source's completed checkpoint is rejected for that source before fetching history. A fresh inventory marks disappeared sources inaccessible in the cache. Cached export/search also applies the current stricter permission policy; relaxing a previous denial requires fresh inventory. These are observations, not an offline proof of present Discord access.

## Coverage and reconciliation

1. Run `inventory` and review the intended text channels, support parents and
   forum containers. Check child threads as individual sources. Use both active
   and archive coverage and record discovery issues, denied sources and fetch
   failures. Recheck previously saved source IDs that disappear; access loss
   alone cannot establish deletion or ticket closure.
2. Check the run manifest for each source's requested interval, completion and
   message counts. A saved checkpoint marks the end of that source's last
   completed routine pull. Resume partial work by run ID. Reconcile suspected
   older gaps with a bounded reread or independent authorized export.
3. Compare records using guild, source/thread and message IDs. Compare time
   coverage per source, including feedback forum posts and ticket threads.
   Checkpoints deduplicate within the working SQLite store. When comparing with
   external exports or SOV, use that destination's prior capture manifests and
   message IDs; the collector has no remote SOV index.
4. For a completed run collected with `preserveRawMessages: true`, use
   `pack --run UUID --out APPROVED_DATA/archives/unique-run`. It writes verified
   gzip JSONL shards by source and UTC month, with counts and SHA-256 hashes.
   Require the final `manifest.json` and verify counts and hashes after any
   approved copy. Keep credentials, private config and SQLite out of SOV.

An archived ticket can still have an outstanding issue. Review the latest
substantive messages and explicit closure evidence when reporting follow-ups.

## Read/search/export

`read --link https://discord.com/channels/SERVER/CHANNEL/MESSAGE --context 10` returns the full requested message and labelled bounded context (0–49 requested per side, API's around behavior determines actual available context). The selected profile checks live source access and message content first.

`search --query TEXT --start ISO --end ISO` defaults to bounded **local** observations. `--backend auto` tries native scoped search then local fallback where supported; `--backend native` requires native availability. Literal local matching includes form/embed/component text, scans at most 100,000 saved records within the selected time/source range and reports actual counts/pause/truncation. Native totals/index results aren't exhaustive history and lack reaction fields; direct-read current evidence when needed. Never say no issue exists after a partial search.

`export --run UUID --out APPROVED_DATA/exports/unique.jsonl` or explicit `--start/--end` writes a new immutable file plus manifest. Optional `--format csv` uses the wiki's parsed five-column schema. It is NOT a full metadata export. Compact manifests in chat point to files; avoid dumping a large bundle into every assistant prompt. Export run membership is a current-version resnapshot, not versioned old message text; preserve original exported files for exact historical snapshots. Export paths must remain under the approved encrypted data directory and never overwrite existing files.

## Backups, restore and storage

`backup --out APPROVED_DATA/backups/unique.sqlite` uses Node's SQLite backup API and checks integrity. Before relying on it, stop the collector, restore to a separate private encrypted directory as `reader.sqlite`, run `doctor`/`status`/bounded export and compare counts/checkpoints/IDs. Never overwrite an active DB or copy only a live main file while ignoring WAL. A same-volume backup doesn't protect against host loss; arrange an approved encrypted off-host copy separately (not provisioned here).

WAL/FULL and one writer balance durable page commits with small batch writes. Normal automatic WAL checkpointing stays enabled. Monitor main DB **plus WAL/SHM, reports, exports and backups**; SQLite backups are not token backups. Free-space checks occur before page writes; retain headroom for restore/migration. Don't run full VACUUM every hour. Schema version 1 rejects newer-version databases rather than silently downgrade. No schema upgrade is currently needed; back up and add an explicit migration before introducing one.

## Retention and deletion

`deployment.retentionDays` records the approved policy; it does NOT secretly activate a deletion schedule. Operator must perform/verify approved retention and copy expiry. The provided command `purge --before ISO --confirm DELETE --copies-acknowledged` deletes messages **by creation time**; choose the correct cutoff for the agreed policy, not a guessed universal Discord rule. `purge --author ID ...` deletes that author's stored messages; it does not certify removal of every quote/mention embedded in another person's text. Inspect affected context and all external copies for a full privacy request. No privacy request should be considered fulfilled by a row-count alone.

Purge marks old runs `data-purged`, removes matching run membership and checkpoints WAL with secure-delete enabled. It cannot erase already-issued files, assistant chats or off-host backups. Delete affected exports/copies or implement an approved non-resurrection/backup expiry process; never restore deleted material. No automatic raw uploads to wiki/SOV/git, and no credentials in backups. If policy cannot be met, stop collecting rather than retain indefinitely.

## Busy/stale lock, token rotation and shutdown

`collector.lock` prevents overlapping manual/hourly writes. It never automatically steals a stale lock. Inspect its PID/token, verify the process is no longer running on the same host, then remove only that stale lock explicitly. Do not kill unrelated processes or delete the database to clear a busy state. Short requests should use an existing labelled snapshot or wait for the active bounded run; don't enqueue unbounded jobs.

On invalid token the client stops making requests. Disable `deployment.enabled`, remove any external scheduler if later installed, revoke/rotate the token in the team-owned Developer Portal, update secret provisioning, and rerun inventory/content/pilot verification. Revoking Discord access does not erase stored data; follow the approved deletion/retention plan. Report incidents via the team's documented contact process. File permissions are not isolation between bots sharing the same OS user.
