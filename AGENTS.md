# Pixie Reader operations

## Credential-use hold — user clarification 2026-11-04

The user states that credential access was granted only to Grok, not Codex. **Do not load the local Pixie credential, retrieve its Keychain fallback, invoke authenticated checks or use it for Discord requests unless the human explicitly confirms Codex's authorization after this clarification.** Prior test setup and file existence are not sufficient to lift this hold. Do not delete, migrate, reset or rotate any credential or change Grok's setup without authorization. The earlier reusable-launcher instructions describe capability, not current permission to use it.

- Follow the user's global hidden-browser/no-screen-sharing instructions. No browser is needed for collector calls.
- For reusable Mac access, run `/bin/zsh -f "/Users/bot/Documents/ChatGPT/Pixie Chess/scripts/pixie-reader.zsh" [--profile pixie|test] COMMAND`.
- Default `pixie` is application `1561958581408899144`, guild `1483585682621337825`. `test` uses the same application, guild `1480800659451154554`. Never silently substitute the test server when Pixie access fails.
- Start with `check`; its saved private result is metadata only, not proof of message delivery, full inventory or production readiness. Do not bypass collector policy/storage/content gates or fabricate approvals to make `pull` work.
- The launcher supplies only the dedicated protected Pixie credential. Do not print/cat it, ask for it in chat, pass it in arguments, copy it to Git/SOV, or select Trueo credentials. No token re-entry is needed while the existing protected credential remains valid.
- Grok's remote collector and this Mac have separate databases/checkpoints. Do not claim a shared instance, synchronize SQLite files or advance local routine checkpoints as if they were the box's. Respect the user-selected authoritative host and explicit test/fallback scope. No remote execution route was established by this launcher.
- No default scheduler, daemon, posting or Discord permission change. Report inaccessible sources honestly.
- Keep source/setup/test evidence and sanitized learning in Codex's own SOV area. Never automatically upload raw Discord bodies/configs/credentials. Preserve the Vault rules and other agents' notes.
