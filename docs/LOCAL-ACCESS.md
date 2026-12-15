# Pixie Reader on macOS

The scoped launcher is an optional adapter for an already-provisioned Mac. It
uses the Node runtime bundled with the ChatGPT desktop app. Hosts with their
own Node setup can use the [portable CLI](SETUP.md).

```sh
/bin/zsh -f scripts/pixie-reader.zsh check
/bin/zsh -f scripts/pixie-reader.zsh --profile test check
/bin/zsh -f scripts/pixie-reader.zsh doctor
/bin/zsh -f scripts/pixie-reader.zsh inventory
/bin/zsh -f scripts/pixie-reader.zsh verify-content
/bin/zsh -f scripts/pixie-reader.zsh pull --start 2026-10-01T00:00:00Z
/bin/zsh -f scripts/pixie-reader.zsh pull
```

Run from the repository root. The default `pixie` profile pins the production
guild. `--profile test` pins the test guild. Both pin the Pixie Reader
application. Each profile expects a private `config.local.json` and its own
data directory under `~/Library/Application Support/Pixie Reader/`. Production
uses `server-1483585682621337825/`; the test profile uses
`test-1480800659451154554/`. See the corresponding disabled examples in
[examples](../examples).

The adapter ignores inherited bot tokens and loads the original protected
Pixie credential from the managed local file or its dedicated macOS Keychain
entry. It reads no credential for `doctor`, `status`, local search or offline
exports. Platform Keychain authorization can still apply. The source repository
contains no credential material.

`check` verifies identity and channel access metadata, writing a minimal
private diagnostic to `latest-access-result.json`. Run `verify-content` to
check sampled message delivery. A Mac and another host using the same bot app
have independent databases and checkpoints. Choose which host owns routine
collection and retain its database for continuity.
