# Self-hosted Coding Agent

A tailored fork of [rivet-dev/sandbox-agent](https://github.com/rivet-dev/sandbox-agent) for self-hosted's internal self-hosted coding-agent setup.

Runs an OpenCode-compatible HTTP server backed by Claude Code (or any supported agent), with patches that fix the upstream OpenCode-compat layer so the official OpenCode web UI and TUI work end-to-end against this server.

## What's different from upstream

OpenCode-compat adapter fixes (`server/packages/opencode-adapter/`):

- `/global/event` now wraps each event as `{ directory, payload }` as the v2 SDK expects (upstream emitted the raw event, breaking the live stream).
- Events are tagged with the *session's* directory, not the requesting client's directory, so the web UI's per-project bucket actually receives them.
- `emit_event` auto-stamps a top-level `id` and propagates `sessionID` into properties.
- `x-opencode-directory` header is percent-decoded before use (upstream stored the encoded form, which broke per-directory routing).
- Stub routes for `GET /vcs/diff` and `PATCH /project/:id` (404s the web UI was hitting).
- `prompt_async` returns `204` immediately instead of blocking on the agent turn, so the UI's submit flow doesn't hang.

Server CLI (`server/packages/sandbox-agent/src/cli.rs`):

- On startup, the server auto-discovers credentials (`~/.claude/.credentials.json`, env vars) and injects them into its own env so spawned agent processes inherit Claude Code OAuth without manual export.

Branding: the agent exposed by the server identifies itself as **"Self-hosted Coding Agent"** in the OpenCode UI.

## Layout

- `server/packages/sandbox-agent` — main binary
- `server/packages/opencode-adapter` — OpenCode-compat HTTP layer mounted at `/opencode/*`
- `deploy/` — Docker-based deploy scripts targeting a LAN VM (build on laptop → docker save → scp → systemd-managed `docker run`)

## Deploy

See [deploy/README.md](deploy/README.md) for the full walkthrough. Short version, from the repo root:

```bash
cp deploy/.env.deploy.example deploy/.env.deploy
# fill in VM_HOST, VM_USER, SSH_KEY_AUTH
PROVIDER_CREDENTIALS=1 ./deploy/deploy.sh
```

Then on the VM, once:

```bash
./deploy/setup-vm.sh
sudo systemctl start sandbox-agent
```

## License

Apache-2.0, inherited from upstream.
