# Trueo → Pixie update bridge — 2026-11-16

> Historical review. See the [changelog](../CHANGELOG.md) and [current setup](SETUP.md) for later changes.

## Scope and result

Compared the current local Trueo implementation, its recorded runtime update,
existing SOV bridge evidence and the latest published Pixie review branch
(`4158452`). The old source checkout still has earlier uncommitted bridge work;
development used an isolated checkout to preserve it. This is a finite update
bridge, not an automatic cross-project sync or proof of remote Grok deployment.

The shared collector functionality was already present. The substantial new
update is **Docker-isolated raw-message analysis**, now available for Pixie with
separate volumes, profile identity checks and additional preflight/regression
checks. Trueo's live deployment, configuration, model login and data are untouched.

## Complete reviewed update map

| Trueo change/process | Pixie disposition |
|---|---|
| Shared `core`, `collect`, `discord`, `records`, `store` runtime update | Already bridged by `3172a76`; retains paced GET-only requests, raw fidelity, checkpoints and SQLite indexes. Pixie's later safety corrections are not overwritten by older Trueo snapshots. |
| On-demand incremental pulls and interrupted-run resume | Existing `pull`/`resume`; no fixed-hour requirement or background schedule. Each authoritative host keeps its own checkpoints. |
| Normal Verified-role ordinary posting privileges | Existing opt-in software allowance while retaining management/Admin rejection and GET-only transport; no Discord roles or permissions are changed. |
| Dedicated config, credential and identity validation | Existing Pixie local adapter pins its own app, server/profile, private tree and data directory. No Trueo credential selector is copied. |
| Raw-preserving collection and cross-source quote handling | Existing shared opt-in raw mode, nested quote/snapshot omission flags and raw-preserving direct reads. |
| Streaming channel/month gzip JSONL and verification | Existing portable `pack`, with compressed/raw hashes, counts, transactional reads and completion manifest; no hard-coded Trueo paths. |
| Trueo `prepare` activation and auto-canary selection | **Not copied**: user-granted Trueo-only policy removal is not Pixie approval. Existing Pixie canary/inventory/privacy/storage/deployment gates and Codex credential hold remain required. |
| Trueo-only collection-only policy exception | **Not widened**: exact Trueo application/guild pair only. Neither Pixie profile can invoke it. |
| Trueo credential connect/Keychain helper | **Not copied**: Pixie already has its own protected credential adapter, currently held for Codex. No login reset, credential migration or credential read. |
| One-shot Trueo SOV raw publisher | **Not automatically ported/executed**: it embeds a Trueo capture date, job and live dataset. Pixie uses portable `pack` followed only by a separately authorized reviewed publication; no raw message upload is implied. Sanitized code/audit evidence is saved to Codex's SOV area. |
| Docker image, pinned base and Codex CLI | New `isolated-analysis/Dockerfile`, same base digest and Codex `0.169.0`, Pixie paths/image. Analysis runtime is independent of Node24 collector runtime. |
| HTTPS CONNECT broker and loopback socket bridge | Ported with the same exact provider hosts/443 and global-address checks; no Discord or host networking from analysis. Broker has no evidence/model-auth mounts. |
| Docker read-only input and private reports | Ported with a complete Pixie pack only; input/report directories disjoint; extra files, unsafe paths, wrong identities and non-private report directories rejected. |
| Separate model login/status | Ported into a **mount-minimal auth service**, not desktop or Trueo authentication. No evidence/report mount during login/status. |
| Boundary verification before every analysis | Ported plus gzip/record identity/integrity, duplicate and total checks, and cgroup CPU/RAM/PID checks. Failure blocks analysis; host preflight reads no message bodies. |
| Model-data transfer and prompt-injection boundary | Owner consent flag defaults false; raw evidence stays out of desktop chat. Agent instructions and host AGENTS explicitly treat messages/reports as untrusted. This does not guarantee perfect model behavior. |
| Build/verify/login/status/analyse/stop process | Ported in the operator launcher; fixed trusted Compose file/project, no inherited Compose/proxy/token overrides, no remote Docker context. `stop` preserves Pixie login/reports and does not touch Trueo. |
| Existing Trueo archives, reports, approval fields, canary and counts | **Never copied**. They are server data, not reusable code or Pixie evidence. |

Code-only source fingerprints are recorded in
[`TRUEO-SOURCE-FINGERPRINTS-2026-11-16.json`](TRUEO-SOURCE-FINGERPRINTS-2026-11-16.json).
They establish what was compared, not automatic future parity. There is no verified
Mac-to-Grok-box route; future remote-only changes need source/evidence delivery.

## Test/audit outcome

- Existing collector tests plus the Python isolation entry: **98/98 Node tests**.
- Nested Python suite: **18/18** host/archive/broker regressions. Tests cover scope,
  traversal, duplicate paths, symlinks/hardlinks, unlisted sensitive-file names,
  hashes/counts/sizes/totals, consent, report protections, remote-context rejection,
  environment filtering and failure-before-agent execution.
- Actual Docker build succeeded. Synthetic Docker smoke test passed **23 offline
  boundary checks** and **24 checks with the public provider TLS route**, plus
  Compose mount inspection, pinned CLI/flag availability and corrupt-archive
  rejection. No login, model inference, real message transfer or Discord call.
- Only the random smoke project's containers and empty volumes were removed.
  Existing Trueo project/volumes and private data were not altered.

## Remaining limits and activation

The earlier [bridge audit](AUDIT-BRIDGE-2026-11-04.md) still documents three P2
collector findings: purged-cache re-ingestion during overlap, large archived
discovery restarting under tight budgets, and narrow-source over-discovery.
This Docker port does not claim to fix them or certify production readiness.

The Docker workflow is **ready for operator setup**, not live-enabled: select an
approved Pixie archive, complete a separate container model login, authorize model
transfer and pass verification. Pixie live collection separately needs explicit
Codex credential authorization and the existing server approval gates. No bot
installation, schedule, live pull, raw SOV publication or remote deployment was
performed. See [the step-by-step runbook](../isolated-analysis/README.md).

Isolation is defense in depth. The model can send data to the allowed provider;
the broker cannot inspect encrypted API paths/content. Docker administrators and
kernel/Docker vulnerabilities remain outside this boundary. Reports are untrusted
and not automatically published. Model correctness is not guaranteed.
