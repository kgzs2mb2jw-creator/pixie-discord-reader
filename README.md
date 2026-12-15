# Pixie Discord Reader

An on-demand Discord collector for one server per configuration. It reads
messages from channels, support threads and forum posts the bot can access,
stores them in SQLite, and resumes from per-source checkpoints. It uses the bot
API with read-only GET requests.

## Start here

1. Install Node 24.17+ (within 24.x), pnpm 11.25.0 and Python 3 for the offline tests.
2. Run the checks below from the repository root.
3. Follow [operator setup](docs/SETUP.md) to select a profile, provision the bot
   credential on your host, and verify source access.
4. Use the [runbook](docs/RUNBOOK.md) for routine pulls, exports and recovery.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
node src/cli.mjs --help
```

## Run an update

Use your operator-owned config and provision `DISCORD_BOT_TOKEN` through your
host's secret mechanism. The [Mac launcher](docs/LOCAL-ACCESS.md) can reuse an
existing Pixie credential stored privately on that Mac.

```sh
node src/cli.mjs doctor --config /private/reader/config.local.json
node src/cli.mjs inventory --config /private/reader/config.local.json
node src/cli.mjs verify-content --config /private/reader/config.local.json

# Choose the history start on the first incremental pull.
node src/cli.mjs pull --config /private/reader/config.local.json --start 2026-10-01T00:00:00Z
# Subsequent pulls catch up from the saved checkpoint for each source.
node src/cli.mjs pull --config /private/reader/config.local.json
# Resume a partial run using the run ID reported by the CLI.
node src/cli.mjs resume --config /private/reader/config.local.json --run RUN_UUID
```

Run `pull` whenever needed, even after days or weeks. For a specific historical
interval, use `collect --start ISO --end ISO`. Add `--source ID` to narrow the
request. A bounded historical collection does not move routine checkpoints.
Use exit code and coverage together: `0` success, `2` partial or uncertified,
`1` rejected or failed. Check source errors before treating a result as complete.

## Collection, storage and analysis

| Area | Where to look |
| --- | --- |
| Pixie production settings and automatic discovery | [Pixie collection-only mode](docs/PIXIE-COLLECTION-ONLY.md) |
| Private ticket threads, archived threads and feedback forums | [Coverage and reconciliation](docs/RUNBOOK.md#coverage-and-reconciliation) |
| Search, export, backup and compressed archives | [Operations runbook](docs/RUNBOOK.md) |
| Docker isolation, offline statistics and optional model-assisted analysis | [Analysis setup and commands](isolated-analysis/README.md) |
| Changes, compatibility and known limits | [Changelog](CHANGELOG.md), [verification matrix](docs/ACCEPTANCE.md), [security](docs/SECURITY.md) |

Keep the bot token, live configuration, databases, exports, archives and reports
in operator-controlled private storage. The optional `pack` command creates a
verified gzip bundle from a completed raw-preserving run. Copy approved bundles
to SOV as a separate step. There is no built-in scheduler or SOV publisher.

Coverage describes what the bot could retrieve at the time of the run.
Inaccessible or deleted sources, deleted-before-fetch messages and historical
edits may be missing. Archived threads may still have outstanding work.
