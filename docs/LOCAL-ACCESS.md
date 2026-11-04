# Reusable Pixie access from Codex and Grok

**Authorization hold (2026-11-04):** the user clarified that they granted token access only to Grok. Codex will not use the local credential again pending explicit confirmation. Earlier successful checks describe what happened, not continuing authorization. No token was deleted/reset, and Grok's setup was not changed.

The hold is now enforced by the adapter: `codexCredentialUseApproved` must be an explicit boolean true **following human authorization** before it inspects a credential path or invokes Keychain. It is false in both actual local profiles and example templates. Do not enable it as part of an offline audit or infer approval from a stored file. Grok's original environment-based CLI is unchanged by this Mac-only gate.

Codex can call Discord directly from this Mac without Grok credits or SSH. Grok's existing remote collector is unchanged. This is the **same Discord bot account**, not a shared process/database: local and remote checkpoints are independent. Do not run competing routine pulls or copy/replace either SQLite database. No public relay, scheduler or daemon is introduced.

## Commands

From the Mac checkout, use its absolute launcher path:

```sh
/bin/zsh -f "/Users/bot/Documents/ChatGPT/Pixie Chess/scripts/pixie-reader.zsh" check
/bin/zsh -f "/Users/bot/Documents/ChatGPT/Pixie Chess/scripts/pixie-reader.zsh" --profile test check
/bin/zsh -f "/Users/bot/Documents/ChatGPT/Pixie Chess/scripts/pixie-reader.zsh" --profile test doctor
```

The default **pixie** profile is guild `1483585682621337825`. The **test** profile is guild `1480800659451154554`. Both require application `1561958581408899144`. Private config/data live respectively under `~/Library/Application Support/Pixie Reader/server-1483585682621337825/` and the existing `…/test-1480800659451154554/`. `--config`, token and profile overrides after the command are rejected. Profile selection does not install a bot, authorize a server or approve its channels.

The adapter validates fixed IDs, private file ownership/modes and distinct data paths. `check` verifies the token's application **before any server request**, then fetches only identity/permission/channel metadata. It saves selected safe fields to `latest-access-result.json` **inside the selected private directory**, never in Git/SOV. It reads zero messages and does not open SQLite or advance checkpoints. Metadata success is not a content canary or proof of complete thread access.

## Reusable credentials

The adapter ignores inherited `DISCORD_BOT_TOKEN`. It reuses only the existing user-provisioned Pixie credential at `…/test-1480800659451154554/bot-token`, checked as non-symlink, mode0600 under owned private directories. No token re-entry, duplicate credential or migration is required. If that file is absent, it supports only the dedicated macOS Keychain service **Pixie Reader Discord Bot**, account **1561958581408899144**. It never reads Trueo's Keychain entry or Grok's environment. Keychain retrieval may require OS authorization. No token is printed, used in OS command arguments or written to reports/config/Git/SOV. Same-user processes remain one trust boundary.

The original `set-local-test-token.zsh` remains a user-operated fallback if the original credential is missing; do not reset a remote/Pixie token merely to connect this launcher. Do not use that helper for Trueo. The new launcher itself does not create, overwrite, migrate or rotate credentials.

## Collection readiness and host choice

The launcher additionally supports offline `pack --run UUID --out /approved/data/UNIQUE` for complete raw-preserving runs. Local/default-local `search` uses only the approved cache without credential loading; explicit native/auto search retains the credential hold. See [shared flow](TRUEO-BRIDGE.md). All other data/deployment/ticket gates remain in force.

Normal `inventory`, `verify-content`, `pull`, `collect`, `resume`, `read`, `search`, `export`, `backup` and `status` use the original collector with all deployment/storage/privacy/ticket gates intact. This adapter does not fabricate policy approvals or content proof. Disabled profiles remain disabled. For a first approved pull, select an explicit history start; later pulls reuse that profile's own completed checkpoints.

Grok continues using `/workspace/pixie-discord-reader/bin/pixie-reader` with its selected remote configuration and protected environment. Those paths/state are reported by Grok in SOV, not mounted or remotely controlled by this launcher. Until a separately verified shared-state service exists, choose one authoritative host per server for incremental collection; Mac read/check/testing is not automatic continuation of Grok's checkpoints.

## Observed setup result — 2026-11-04

The reusable launcher authenticated from the existing private Pixie file with no token re-entry. **Test** metadata check succeeded: all three text containers readable/eligible, Message Content application flag on, three explicit posting-permission warnings. Zero message bodies read; full deployment/inventory gates remain false/unreviewed. The **actual Pixie** profile returned Discord HTTP404 (`SOURCE_INACCESSIBLE`) at the server-access check. This does not distinguish missing installation, unavailable server or an incorrect/unavailable target ID. A server manager must confirm the intended server ID, installation and access before declaring Pixie ready. No Discord setting was changed.

The Pixie-guild profile was prepared disabled in its own private directory. Existing test config/credential were preserved; existing SQLite file hashes were unchanged after both checks. No remote configuration/state was touched. This confirms reusable local authentication, **not** shared remote checkpoint access or full Pixie readiness.

The user subsequently confirmed the bot **has not yet been added to Pixie** and requested preparation only. The HTTP404 is therefore expected pending installation, not a code-build failure. The software/launcher are ready to add; do not keep probing that server before the user confirms installation. After installation, verify actual channel/content access and complete the server-specific approval/configuration fields before enabling collection. No further build, token reset or scheduled job is needed for the install step.
