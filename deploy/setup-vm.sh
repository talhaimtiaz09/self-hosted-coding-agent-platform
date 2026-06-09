#!/usr/bin/env bash
# Standalone one-time provisioning. deploy.sh already does all of this;
# this script is kept around as a manual fallback / inspection helper.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

if ! command -v docker >/dev/null; then
    echo "error: docker not installed on this VM." >&2; exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
    echo "error: docker compose plugin not available. Install with: sudo apt install docker-compose-plugin" >&2; exit 1
fi

: "${PROJECTS_DATA_ROOT:=/var/sandbox/projects}"

sudo mkdir -p /etc/sandbox-agent /etc/sandbox-agent/traefik-dynamic /etc/sandbox-agent/projects "${PROJECTS_DATA_ROOT}"
sudo cp docker-compose.yml /etc/sandbox-agent/docker-compose.yml
sudo cp traefik.yml         /etc/sandbox-agent/traefik.yml
sudo cp traefik-dynamic/00-base.yml /etc/sandbox-agent/traefik-dynamic/00-base.yml
for f in projects/*.template.*; do
    sudo cp "$f" /etc/sandbox-agent/projects/
done

# Stop and disable host-side Caddy if present — Traefik owns :80 now.
if systemctl list-unit-files caddy.service >/dev/null 2>&1; then
    sudo systemctl disable --now caddy 2>/dev/null || true
fi

if [[ ! -f /etc/sandbox-agent/env ]]; then
    sudo tee /etc/sandbox-agent/env >/dev/null <<'EOF'
# Optional fallback provider API keys. Prefer per-user/project credentials.
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
EOF
fi
sudo chmod 600 /etc/sandbox-agent/env
sudo chown root:root /etc/sandbox-agent/env

# Shared external network that per-project compose stacks attach to.
sudo docker network inspect sandbox-edge >/dev/null 2>&1 \
    || sudo docker network create sandbox-edge

sudo cp sandbox-agent.service     /etc/systemd/system/sandbox-agent.service
sudo systemctl daemon-reload
sudo systemctl enable sandbox-agent
sudo systemctl restart sandbox-agent

echo
echo "==> next:"
echo "  - Sign in to the admin panel: https://agent.example.com/admin/"
echo "  - Health check:                curl -H 'Host: agent.example.com' http://127.0.0.1/admin/healthz"
echo "  - Tail logs:                   sudo journalctl -fu sandbox-agent"
