# Self-Hosted Coding Agent Platform

A self-hosted AI coding-agent platform built around `sandbox-agent`, an OpenCode-compatible web frontend, a Claude Code-compatible backend path, per-project sandboxes, reverse proxy routing, persistent sessions, and shareable developer access.

This repository is prepared as a public-safe portfolio version of a production-style platform prototype. It preserves the useful architecture and implementation patterns while removing private infrastructure, company branding, credentials, and deployment-specific hostnames.

## Why It Exists

AI coding tools are usually personal and local. This project explores a team-ready model where each project gets an isolated workspace, persistent agent sessions, browser access through OpenCode, and a controlled authentication boundary for developers who bring their own provider credentials.

## Architecture Overview

```text
Developer browser
  |
  | HTTPS
  v
Reverse proxy / Traefik
  |-- admin.example.com              -> admin-panel
  |-- sandbox-<project>.example.com  -> sandbox-agent API
  |-- opencode-<project>.example.com -> OpenCode web UI

Per project:
  /var/sandbox/projects/<id>/state -> sessions, provider auth state, metadata
  /var/sandbox/projects/<id>/repos -> checked-out project repositories
  sandbox-agent-<id>               -> agent API, OpenCode compatibility layer
  opencode-web-<id>                -> browser coding interface
  provider-login-<id>              -> optional interactive provider login helper
```

See [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/setup.md](docs/setup.md) for the deeper walkthrough.

## Tech Stack

- Rust / Axum services for the sandbox-agent runtime.
- TypeScript packages and SDKs for client integrations.
- OpenCode-compatible HTTP routes and event streaming.
- Docker Compose for local and VM-based deployment.
- Traefik for host-based routing and forward-auth integration.
- SQLite-backed admin/project/session metadata.
- Optional provider integrations through environment variables or per-user auth flows.

## Features

- OpenCode web compatibility for browser-based coding sessions.
- Claude Code-compatible backend path for agent process orchestration.
- Per-project sandbox state and repository mounts.
- Persistent sessions and resumable project workspaces.
- Admin panel for project/user access management.
- Reverse-proxy routing for admin, sandbox API, and OpenCode UI hosts.
- BYO credential model for Anthropic/OpenAI-compatible providers.
- Docker-based deployment flow suitable for a single VM or homelab.

## Credential Model

This public version assumes a bring-your-own-credentials model:

- Users provide their own provider credentials or API keys.
- API keys should be stored as masked CI/host secrets or injected at runtime.
- Provider OAuth/session files, when used, should be scoped per user or per project.
- Do not share a personal subscription account across multiple users.
- Do not commit `.env`, auth files, OAuth session files, tunnel configs, or provider tokens.

## Local / Self-Hosted Flow

```bash
cp .env.example .env
cp deploy/.env.deploy.example deploy/.env.deploy

# Fill in VM_HOST, VM_USER, ADMIN_PUBLIC_URL, and domain settings.
# Use SSH keys for VM access.

./deploy/deploy.sh
```

For local development, use the package-specific commands in the upstream server/frontend packages. For a VM deployment, see [docs/setup.md](docs/setup.md).

## Security Limitations

This is a portfolio-ready platform prototype, not a turnkey secure multi-tenant SaaS:

- Sandboxes still run with meaningful access to mounted project files.
- Docker socket access in the admin/control plane is powerful and must be protected.
- Provider credentials are bearer-equivalent secrets.
- Browser-accessible terminals must be protected by authentication and network controls.
- Reverse-proxy and DNS rules must be reviewed before exposing anything publicly.

Read [SECURITY.md](SECURITY.md) before deploying.

## Roadmap

- Harden project isolation and least-privilege container permissions.
- Replace any remaining broad Docker socket usage with a narrower control API.
- Add first-class per-user provider credential storage.
- Add audit logs for project access, session starts, and credential events.
- Add automated public secret scanning in CI.
- Package a minimal local demo profile.

## Portfolio Value

This repo demonstrates platform engineering work across agent orchestration, browser IDE integration, reverse proxy design, persistent developer workspaces, credential-boundary design, Docker-based operations, and public-release sanitization.

## Attribution

This project is derived from the Apache-2.0 licensed [`rivet-dev/sandbox-agent`](https://github.com/rivet-dev/sandbox-agent) ecosystem with additional deployment, OpenCode compatibility, and self-hosting work. See [LICENSE](LICENSE).
