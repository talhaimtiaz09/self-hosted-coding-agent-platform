# Setup Guide

## Prerequisites

- Linux VM with Docker and Docker Compose available.
- SSH key access from your workstation to the VM.
- VM user with non-interactive sudo for Docker/systemd setup.
- DNS records for your admin, sandbox, and OpenCode hostnames.
- Provider credentials supplied per user/project or through runtime secrets.

## Prepare Config

```bash
cp .env.example .env
cp deploy/.env.deploy.example deploy/.env.deploy
```

Edit `deploy/.env.deploy`:

```env
VM_HOST=agent-vm.example.com
VM_USER=ubuntu
ADMIN_PUBLIC_URL=https://agent.example.com
ADMIN_COOKIE_DOMAIN=example.com
DEFAULT_PROJECT_ZONE=example.com
```

Use `SSH_IDENTITY_FILE` only when your default SSH key is not the deploy key.

## Deploy

```bash
./deploy/deploy.sh
```

The script syncs source to the VM, builds the image there, installs Compose and Traefik configuration, and starts the `sandbox-agent` systemd unit.

## Create A Project

Use the admin panel or admin-panel CLI to create a project. A project gets a separate state directory and repository directory:

```text
/var/sandbox/projects/<id>/state
/var/sandbox/projects/<id>/repos
```

Point the project hostnames at your VM, then open the OpenCode URL for that project.

## Provider Credentials

Choose one credential path:

- Per-user provider login through an interactive provider helper.
- Per-project provider credential files stored in the project state directory.
- API keys injected by host secret management or environment variables.

Do not commit real provider credentials or copy local auth files into this repository.

## Verification

```bash
curl -H 'Host: agent.example.com' http://127.0.0.1/admin/healthz
sudo systemctl status sandbox-agent
docker compose -f /etc/sandbox-agent/docker-compose.yml ps
```

Replace `agent.example.com` with your configured admin host.
