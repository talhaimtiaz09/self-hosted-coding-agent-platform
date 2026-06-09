# Deploy

This directory contains a single-VM deployment flow for the self-hosted coding-agent platform.

## Model

```text
Internet / private network
  -> Traefik on VM :80/:443
     -> admin-panel
     -> sandbox-agent project APIs
     -> OpenCode web frontends
```

Each project stores state and repositories under:

```text
/var/sandbox/projects/<project-id>/state
/var/sandbox/projects/<project-id>/repos
```

## First-Time Setup

1. Prepare a Linux VM with Docker and Docker Compose.
2. Configure SSH key access for the deploy user.
3. Allow the deploy user to run required `sudo` operations non-interactively.
4. Point your admin and project DNS records at the VM.
5. Copy and edit the deploy environment file:

```bash
cp deploy/.env.deploy.example deploy/.env.deploy
```

Set at least:

```env
VM_HOST=agent-vm.example.com
VM_USER=ubuntu
ADMIN_PUBLIC_URL=https://agent.example.com
ADMIN_COOKIE_DOMAIN=example.com
DEFAULT_PROJECT_ZONE=example.com
```

## Run Deploy

```bash
./deploy/deploy.sh
```

The script syncs the repository to the VM, builds the Docker image on the VM, installs Compose/Traefik/systemd files, starts the stack, and checks `/admin/healthz`.

## Auth And Credentials

Use a bring-your-own credential model:

- Developers authenticate to providers with their own accounts or provide their own API keys.
- Provider auth files are stored per user or per project, outside Git.
- Fallback API keys may be injected through `/etc/sandbox-agent/env` on the VM.
- Do not commit provider tokens, OAuth session files, tunnel credentials, or deploy secrets.

## Operations

Useful VM commands:

```bash
sudo systemctl status sandbox-agent
sudo journalctl -fu sandbox-agent
docker compose -f /etc/sandbox-agent/docker-compose.yml ps
docker compose -f /etc/sandbox-agent/docker-compose.yml logs --tail=100 -f
```

## Security Notes

- Protect the admin panel with SSO, VPN, or trusted private networking.
- Treat Docker socket access as infrastructure-admin access.
- Keep project state directories private and backed up.
- Use real TLS and DNS for any non-local deployment.
- Review [../SECURITY.md](../SECURITY.md) before exposing the platform.
