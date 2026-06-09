#!/usr/bin/env bash
# End-to-end deploy. Source is rsync'd to the VM; the docker image is built
# there; docker-compose orchestrates the admin panel, Traefik, sandbox-agent,
# provider-login helper containers, and OpenCode web frontends.
#
# Pipeline:
#   1. rsync source to VM            (delta-only after the first run)
#   2. ssh: docker build on VM       (layer cache stays warm)
#   3. ssh: write compose / Traefik files into /etc/sandbox-agent/
#   4. ssh: install systemd unit
#   5. ssh: docker compose up -d via systemd restart
#   6. ssh: curl /opencode/global/health
#
# Required env (set in deploy/.env.deploy, gitignored):
#   VM_HOST     hostname or IP of the deploy target
#   VM_USER     ssh user on the deploy target
#
# Optional:
#   VM_PORT              defaults to 22
#   SSH_IDENTITY_FILE    optional private key path for ssh/rsync
#   IMAGE_TAG            defaults to self-hosted-coding-agent-platform:latest
#   SKIP_RSYNC=1         don't sync source (reuse what's on the VM)
#   SKIP_BUILD=1         skip docker build (reuse existing image on VM)
#   REMOTE_SRC_DIR       defaults to ~/sandbox-agent
#
# Prerequisites:
#   - SSH key auth to the VM.
#   - VM_USER can run sudo non-interactively for Docker/systemd operations.

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd "$SCRIPT_DIR/.." && pwd)

step() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
fail() { printf '\033[1;31merror: %s\033[0m\n' "$*" >&2; exit 1; }

if [[ -f "$SCRIPT_DIR/.env.deploy" ]]; then
    set -a
    # shellcheck disable=SC1091
    source "$SCRIPT_DIR/.env.deploy"
    set +a
fi

: "${VM_PORT:=22}"
: "${IMAGE_TAG:=self-hosted-coding-agent-platform:latest}"
: "${REMOTE_SRC_DIR:=sandbox-agent}"
# Per-project state/repos roots — every project lives at /var/sandbox/projects/<id>/.
# admin-panel manages them; deploy.sh only ensures the parent dir exists.
: "${PROJECTS_DATA_ROOT:=/var/sandbox/projects}"
: "${REMOTE_CFG_DIR:=/etc/sandbox-agent}"
: "${DOCKERFILE:=docker/runtime/Dockerfile.full}"
# Health: admin-panel exposes /admin/healthz on the public admin host.
: "${HEALTH_HOST:=agent.example.com}"
: "${HEALTH_URL:=http://127.0.0.1/admin/healthz}"
: "${HEALTH_TIMEOUT_S:=60}"

# Admin-panel bootstrap admin. Only used on the very first boot when the DB
# has zero users; subsequent deploys can leave ADMIN_PASSWORD blank.
: "${ADMIN_USERNAME:=admin}"
if [[ -z "${ADMIN_PASSWORD:-}" ]]; then
    ADMIN_PASSWORD=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 24)
    GENERATED_ADMIN_PASSWORD=1
fi
: "${ADMIN_EMAIL:=}"
# Parent domain for session cookies (cross-host SSO via forward-auth). Leave
# blank to keep cookies host-only — forward-auth on project routes will then
# loop through login on every request.
: "${ADMIN_COOKIE_DOMAIN:=}"
# Public URL of the admin panel (used by forward-auth to build absolute
# login redirects so the browser is sent to a publicly resolvable host).
: "${ADMIN_PUBLIC_URL:=https://agent.example.com}"
# Default Cloudflare zone admin UI auto-fills in the New Project form.
# Falls back to ADMIN_COOKIE_DOMAIN since that's the parent that already
# covers admin + project hostnames in the SSO setup.
: "${DEFAULT_PROJECT_ZONE:=${ADMIN_COOKIE_DOMAIN}}"

missing=()
[[ -z "${VM_HOST:-}" ]] && missing+=(VM_HOST)
[[ -z "${VM_USER:-}" ]] && missing+=(VM_USER)
(( ${#missing[@]} > 0 )) && fail "missing required env: ${missing[*]} (see deploy/.env.deploy.example)"

command -v rsync >/dev/null || fail "rsync not in PATH on the laptop"

SSH_BASE="ssh -o StrictHostKeyChecking=accept-new
              -o PreferredAuthentications=publickey
              -o ServerAliveInterval=30
              -p $VM_PORT"

if [[ -n "${SSH_IDENTITY_FILE:-}" ]]; then
    SSH_BASE="$SSH_BASE -i $SSH_IDENTITY_FILE"
fi

run_ssh()   { $SSH_BASE "${VM_USER}@${VM_HOST}" "$@"; }
run_rsync() { rsync -e "$SSH_BASE" "$@"; }

# ---- 1) rsync source -------------------------------------------------------

if [[ "${SKIP_RSYNC:-0}" != "1" ]]; then
    step "rsync source to ${VM_USER}@${VM_HOST}:~/${REMOTE_SRC_DIR}/"
    run_ssh "mkdir -p ~/${REMOTE_SRC_DIR}"
    run_rsync -az --delete \
        --exclude='.git/' \
        --exclude='target/' \
        --exclude='node_modules/' \
        --exclude='**/node_modules/' \
        --exclude='dist/' \
        --exclude='**/dist/' \
        --exclude='deploy/.env.deploy' \
        --exclude='*.tsbuildinfo' \
        --exclude='.cache/' \
        --exclude='.turbo/' \
        --exclude='**/.turbo/' \
        --info=stats1 \
        "$REPO_ROOT/" "${VM_USER}@${VM_HOST}:${REMOTE_SRC_DIR}/"
else
    step "SKIP_RSYNC=1 — reusing source already on VM"
fi

# ---- 2) docker build on VM -------------------------------------------------

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
    step "docker build on VM"
    run_ssh "bash -s" <<REMOTE
set -e
cd ~/${REMOTE_SRC_DIR}
DOCKER_BUILDKIT=1 docker build \
    --platform linux/amd64 \
    -f $DOCKERFILE \
    -t $IMAGE_TAG \
    .
REMOTE
else
    step "SKIP_BUILD=1 — reusing existing image on VM"
fi

# ---- 3) provision compose + nginx + systemd --------------------------------

step "install/refresh compose, nginx, systemd units in ${REMOTE_CFG_DIR}"
run_ssh "bash -s" <<REMOTE
set -e

SUDO() { sudo -n "\$@"; }

SUDO mkdir -p ${REMOTE_CFG_DIR} ${REMOTE_CFG_DIR}/traefik-dynamic ${REMOTE_CFG_DIR}/projects ${PROJECTS_DATA_ROOT}
# Compose + Traefik static & dynamic config
SUDO cp ~/${REMOTE_SRC_DIR}/deploy/docker-compose.yml        ${REMOTE_CFG_DIR}/docker-compose.yml
SUDO cp ~/${REMOTE_SRC_DIR}/deploy/traefik.yml               ${REMOTE_CFG_DIR}/traefik.yml
# Drop the legacy single-file dynamic config + standalone nginx.conf if a
# previous deploy left them (they were used by the retired default project).
SUDO rm -f ${REMOTE_CFG_DIR}/traefik-dynamic.yml ${REMOTE_CFG_DIR}/nginx.conf
# Refresh the dynamic config directory. Per-project files (written by
# admin-panel) live alongside 00-base.yml in here — preserve them by only
# replacing the base file.
SUDO cp ~/${REMOTE_SRC_DIR}/deploy/traefik-dynamic/00-base.yml \
        ${REMOTE_CFG_DIR}/traefik-dynamic/00-base.yml
# Per-project templates, consumed by admin-panel's orchestrator. Refresh all
# *.template.* files (compose, traefik fragment, opencode-nginx config) so
# adding new templates here doesn't require touching deploy.sh.
for f in ~/${REMOTE_SRC_DIR}/deploy/projects/*.template.*; do
    SUDO cp "\$f" ${REMOTE_CFG_DIR}/projects/
done

# Shared external network that per-project compose stacks attach to. Created
# idempotently — `docker network create` exits non-zero if it already exists,
# which is fine here.
SUDO docker network inspect sandbox-edge >/dev/null 2>&1 \
    || SUDO docker network create sandbox-edge

# compose .env file: bootstrap admin user for admin-panel. Source of truth
# is .env.deploy (per-deploy). Old ADMIN_BIND_ADDR/ADMIN_PORT (pre-phase-1)
# are no longer written here.
SUDO tee ${REMOTE_CFG_DIR}/.env >/dev/null <<COMPOSE_ENV
ADMIN_USERNAME=${ADMIN_USERNAME}
ADMIN_PASSWORD=${ADMIN_PASSWORD}
ADMIN_EMAIL=${ADMIN_EMAIL}
ADMIN_COOKIE_DOMAIN=${ADMIN_COOKIE_DOMAIN}
ADMIN_PUBLIC_URL=${ADMIN_PUBLIC_URL}
DEFAULT_PROJECT_ZONE=${DEFAULT_PROJECT_ZONE}
COMPOSE_ENV
SUDO chmod 600 ${REMOTE_CFG_DIR}/.env

# Retire host-side Caddy. It used to own :80; Traefik owns :80 now and the
# two would collide, so the Caddy systemd unit gets stopped + disabled.
# Caddyfile is left alone — flipping back means re-enabling the unit.
if systemctl list-unit-files caddy.service >/dev/null 2>&1; then
    SUDO systemctl disable --now caddy 2>/dev/null || true
fi
# opencode-web image is built once on the VM (Dockerfile fetches the
# official binary); per-project compose stacks reference the tag.
SUDO rm -rf ${REMOTE_CFG_DIR}/opencode-web
SUDO cp -r ~/${REMOTE_SRC_DIR}/deploy/opencode-web ${REMOTE_CFG_DIR}/opencode-web
# admin-panel build context (control plane: project CRUD, forward-auth, UI).
SUDO rm -rf ${REMOTE_CFG_DIR}/admin-panel
SUDO cp -r ~/${REMOTE_SRC_DIR}/deploy/admin-panel ${REMOTE_CFG_DIR}/admin-panel
# Drop legacy build contexts that no longer exist in the repo.
SUDO rm -rf ${REMOTE_CFG_DIR}/admin-ui ${REMOTE_CFG_DIR}/login-ui

# /etc/sandbox-agent/env (chmod 600). Optional fallback API keys.
if [ ! -f ${REMOTE_CFG_DIR}/env ]; then
    SUDO tee ${REMOTE_CFG_DIR}/env >/dev/null <<'EOF'
# Optional fallback provider API keys. Prefer per-user/project credentials.
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
EOF
fi
SUDO chmod 600 ${REMOTE_CFG_DIR}/env
SUDO chown root:root ${REMOTE_CFG_DIR}/env

# Stop any prior deploy's containers — including the retired default-project
# stack + admin-ui + standalone nginx so they don't sit orphaned after this
# refactor. The new compose only brings up admin-panel + traefik.
SUDO docker rm -f sandbox-agent sandbox-agent-default 2>/dev/null || true
SUDO docker rm -f claude-creds   claude-creds-default 2>/dev/null || true
SUDO docker rm -f opencode-web   opencode-web-default 2>/dev/null || true
SUDO docker rm -f admin-ui admin-panel sandbox-nginx traefik docker-proxy opencode-web-image 2>/dev/null || true

# Rebuild any image whose build context changed. opencode-web-image runs
# `true` and exits — the build is the point, the container itself is not.
SUDO docker compose -f ${REMOTE_CFG_DIR}/docker-compose.yml build admin-panel opencode-web-image 2>&1 | tail -5

# Install / refresh systemd unit (compose-managed).
SUDO cp ~/${REMOTE_SRC_DIR}/deploy/sandbox-agent.service \
        /etc/systemd/system/sandbox-agent.service
# Drop any prior provider credential refresh timer. Credentials should be
# managed explicitly per provider/user.
SUDO systemctl disable --now claude-refresh.timer 2>/dev/null || true
SUDO rm -f /etc/systemd/system/claude-refresh.timer /etc/systemd/system/claude-refresh.service
SUDO systemctl daemon-reload
SUDO systemctl enable sandbox-agent >/dev/null
# Stop+start is more reliable than restart for a Type=oneshot unit driving
# docker compose: 'restart' has hung in the field while 'stop; start' picks
# up the new images and freshly-restarts each container reliably.
SUDO systemctl stop sandbox-agent || true
SUDO timeout 90 systemctl start sandbox-agent
sleep 2
SUDO systemctl is-active sandbox-agent

docker image prune -f >/dev/null 2>&1 || true
REMOTE

# ---- 4) health check -------------------------------------------------------

step "wait for ${HEALTH_URL} (Host: ${HEALTH_HOST}, timeout ${HEALTH_TIMEOUT_S}s)"
deadline=$(( $(date +%s) + HEALTH_TIMEOUT_S ))
while :; do
    if out=$(run_ssh "curl -fsS -H 'Host: ${HEALTH_HOST}' '${HEALTH_URL}'" 2>/dev/null); then
        echo "    healthy: ${out}"
        break
    fi
    if (( $(date +%s) > deadline )); then
        echo "    last journal:"
        run_ssh "sudo -n journalctl -u sandbox-agent --no-pager -n 30" || true
        echo "    container state:"
        run_ssh "docker ps -a --filter name=sandbox" || true
        fail "health check failed after ${HEALTH_TIMEOUT_S}s"
    fi
    sleep 2
done

step "deploy complete"
echo "    image:        ${IMAGE_TAG}  (built on VM)"
echo "    on:           ${VM_USER}@${VM_HOST}:${VM_PORT}"
echo "    config:       ${REMOTE_CFG_DIR}/"
echo "    projects:     ${PROJECTS_DATA_ROOT}/<id>/  (state + repos per project)"
echo "    health:       ${HEALTH_URL}"
echo "    admin URL:    ${ADMIN_PUBLIC_URL}/admin/"
echo "    host ports:"
echo "      80  ->  Traefik (admin + per-project sandbox + opencode hostnames)"
if [[ "${GENERATED_ADMIN_PASSWORD:-0}" == "1" ]]; then
    echo
    echo "    ▶ generated admin password (use only if DB has no users — first boot):"
    echo "      username: ${ADMIN_USERNAME}"
    echo "      password: ${ADMIN_PASSWORD}"
    echo "      (set ADMIN_PASSWORD in deploy/.env.deploy to stop regenerating)"
fi
