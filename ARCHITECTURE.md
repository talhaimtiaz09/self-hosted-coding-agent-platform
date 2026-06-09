# Architecture

## System Shape

The platform is designed around one control plane and many project sandboxes.

```text
                         Developer Browser
                                |
                                v
                       Traefik / Reverse Proxy
              +-----------------+-----------------+
              |                 |                 |
       admin.example.com  sandbox-*.example.com  opencode-*.example.com
              |                 |                 |
              v                 v                 v
        admin-panel       sandbox-agent API    OpenCode web
              |                 |                 |
              +--------- project membership ------+
                                |
                                v
                  /var/sandbox/projects/<project-id>/
                       |-- state/  session and auth state
                       |-- repos/  project source checkouts
```

## Core Components

`sandbox-agent` is the project runtime. It exposes the agent API, OpenCode-compatible routes, session management, event streaming, process control, and terminal support.

`opencode-web` is the browser UI. A small reverse-proxy layer can pre-seed the sandbox URL so developers land in the correct project environment.

`admin-panel` owns project records, user access, membership checks, and project lifecycle operations.

`Traefik` handles host-based routing and forward-auth checks for project-scoped hosts.

`provider-login` helper containers provide an optional browser-accessible terminal for per-user or per-project provider authentication flows. API-key based providers can skip this and use injected runtime secrets.

## Request Flow

1. A developer opens an OpenCode project URL.
2. Traefik checks the request through the admin-panel forward-auth endpoint.
3. The OpenCode web UI connects to the project sandbox-agent endpoint.
4. The sandbox-agent starts or resumes a session under the project workspace.
5. Agent events stream back through the OpenCode-compatible event endpoints.
6. Provider calls use credentials supplied by the user, project, or runtime secret store.

## Project Isolation Model

Each project gets separate host directories:

```text
/var/sandbox/projects/<id>/state
/var/sandbox/projects/<id>/repos
```

The state directory stores session databases, provider auth state, and runtime metadata. The repos directory stores source checkouts that the agent can edit. This is isolation by filesystem layout and container boundary, not a formal multi-tenant security boundary.

## OpenCode Compatibility

The OpenCode adapter maps OpenCode-style session, event, model, permission, and project routes onto the sandbox-agent runtime. Important compatibility work includes event envelope shape, directory-aware routing, non-blocking prompt submission, and stub routes expected by OpenCode clients.

## Deployment Model

The included deployment flow targets a single Linux VM:

- Source is synchronized by `rsync`.
- Docker images are built on the VM.
- Compose and Traefik configs are installed under `/etc/sandbox-agent`.
- `systemd` starts the compose stack.
- Per-project stacks are rendered from templates.

The deploy script expects SSH key authentication and passwordless sudo for the VM user.

## Trust Boundaries

- Reverse proxy: public entry point and authentication boundary.
- Admin panel: high-trust control plane with project lifecycle permissions.
- Docker daemon: privileged infrastructure control plane.
- Project sandbox: workspace where agent processes operate.
- Provider credentials: bearer-equivalent secrets supplied by users or runtime configuration.

## Public-Safe Assumptions

The repository uses `example.com` hostnames and placeholder values. Replace them with your own DNS, TLS, and identity-provider setup before deployment.
