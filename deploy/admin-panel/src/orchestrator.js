// Project orchestrator. Renders compose + Traefik templates, runs
// `docker compose up -d` / `down`, and updates the DB.
//
// Shells out to docker-cli for compose operations because the docker engine
// HTTP API doesn't expose compose-level semantics (project grouping, stack
// down --volumes, etc.). The docker socket is bind-mounted into this
// container.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { insertProject, getProject, updateProjectStatus, deleteProject as dbDeleteProject } from "./db.js";

const CFG_DIR = process.env.CFG_DIR || "/etc/sandbox-agent";
const PROJECTS_DATA_DIR = process.env.PROJECTS_DATA_DIR || "/var/sandbox/projects";
const IMAGE_TAG = process.env.IMAGE_TAG || "self-hosted-coding-agent-platform:latest";
// Public URL of the admin panel — used by the in-opencode banner so the
// "Log in to Claude" link points to a publicly resolvable hostname rather
// than the internal docker service name.
const ADMIN_PUBLIC_URL = (process.env.ADMIN_PUBLIC_URL || "").replace(/\/+$/, "");

const COMPOSE_TEMPLATE = path.join(CFG_DIR, "projects", "compose.template.yml");
const TRAEFIK_TEMPLATE = path.join(CFG_DIR, "projects", "traefik.template.yml");
const NGINX_OPENCODE_TEMPLATE = path.join(CFG_DIR, "projects", "nginx-opencode.template.conf");
const TRAEFIK_DYNAMIC_DIR = path.join(CFG_DIR, "traefik-dynamic");

// Derive the opencode UI hostname from the sandbox hostname.
//   sandbox-acme.example.com  ->  opencode-acme.example.com   (recommended; single-level subdomain)
//   sandbox.acme.example.com  ->  opencode.acme.example.com   (two-level; needs nested-wildcard cert)
//   acme.example.com          ->  opencode.acme.example.com   (fallback)
//
// Single-level subdomains (sandbox-<proj>.* / opencode-<proj>.*) work with
// Cloudflare's free Universal SSL cert (*.zone). Two-level subdomains
// (sandbox.<proj>.* / opencode.<proj>.*) require Cloudflare's paid
// Advanced Certificate Manager or a custom cert.
function deriveOpencodeHostname(sandboxHostname) {
  const parts = sandboxHostname.split(".");
  if (parts.length < 2) return `opencode-${sandboxHostname}`;
  // Hyphenated single-level: sandbox-<rest> -> opencode-<rest>
  if (parts[0].startsWith("sandbox-")) {
    parts[0] = `opencode-${parts[0].substring("sandbox-".length)}`;
    return parts.join(".");
  }
  // Dotted two-level: sandbox.<rest> -> opencode.<rest>
  if (parts[0] === "sandbox") {
    parts[0] = "opencode";
    return parts.join(".");
  }
  return `opencode-${sandboxHostname}`;
}

// Build the sandbox API URL the opencode UI should auto-connect to. We
// route it through the OPENCODE hostname (not the sandbox hostname) so the
// browser's XHRs stay same-origin — no CORS preflight, no 302 from
// forward-auth breaking the fetch. nginx-opencode-<id> proxies /opencode/*
// to sandbox-agent-<id> internally.
function deriveSameOriginSandboxUrl(opencodeHostname) {
  return `https://${opencodeHostname}/opencode`;
}

const SLUG_RE = /^[a-z0-9-]+$/;
const HOSTNAME_RE = /^[a-z0-9.-]+$/;

export function validateProjectInput({ id, hostname, name }) {
  if (!id || !SLUG_RE.test(id)) throw new Error(`invalid project id: ${id} (must match ${SLUG_RE})`);
  if (!hostname || !HOSTNAME_RE.test(hostname)) throw new Error(`invalid hostname: ${hostname}`);
  if (!name || name.length === 0) throw new Error("name is required");
}

function renderTemplate(templatePath, replacements) {
  let body = fs.readFileSync(templatePath, "utf8");
  for (const [k, v] of Object.entries(replacements)) {
    body = body.split(`__${k}__`).join(v);
  }
  // Sanity-check: no leftover placeholders.
  const leftover = body.match(/__[A-Z_]+__/);
  if (leftover) {
    throw new Error(`unsubstituted placeholder ${leftover[0]} in ${templatePath}`);
  }
  return body;
}

function dockerCompose(args, { cwd = CFG_DIR } = {}) {
  const r = spawnSync("docker", ["compose", ...args], {
    cwd,
    stdio: "pipe",
    encoding: "utf8",
  });
  if (r.status !== 0) {
    throw new Error(`docker compose ${args.join(" ")} failed (${r.status}):\n${r.stderr}`);
  }
  return r.stdout;
}

// Write file atomically (tmp + rename) so reading processes never see a
// half-written file AND so inotify fires reliably. Traefik's file-watcher
// on docker bind-mounts is known to miss in-place writeFileSync events.
function writeFileAtomic(filePath, content) {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filePath);
}

// Kick Traefik to re-scan the dynamic config directory. Even with watch:
// true + atomic writes, bind-mount inotify is flaky enough that a tiny
// restart is the cheapest reliable signal. ~1s blip on existing requests.
function nudgeTraefik() {
  const r = spawnSync("docker", ["restart", "traefik"], {
    stdio: "pipe",
    encoding: "utf8",
  });
  if (r.status !== 0) {
    console.warn(`[orchestrator] traefik restart returned ${r.status}: ${r.stderr.trim()}`);
  }
}

export async function createProject({ id, name, hostname }) {
  validateProjectInput({ id, name, hostname });
  if (getProject(id)) throw new Error(`project '${id}' already exists`);

  const projectRoot = path.join(PROJECTS_DATA_DIR, id);
  const stateDir = path.join(projectRoot, "state");
  const reposDir = path.join(projectRoot, "repos");
  const projectCfgDir = path.join(CFG_DIR, "projects", id);
  const composeFile = path.join(projectCfgDir, "compose.yml");
  const traefikFile = path.join(TRAEFIK_DYNAMIC_DIR, `${id}.yml`);
  const nginxOpencodeFile = path.join(projectCfgDir, "nginx-opencode.conf");
  const opencodeHostname = deriveOpencodeHostname(hostname);
  const sameOriginSandboxUrl = deriveSameOriginSandboxUrl(opencodeHostname);

  // 1. Host dirs (state + repos owned by UID 1000 to match container user).
  // Also seed an empty project folder inside repos/ so opencode-web sees
  // something to open right out of the gate — users can drop a git repo
  // there later (or just edit files inside it).
  fs.mkdirSync(projectCfgDir, { recursive: true });
  fs.mkdirSync(path.join(stateDir, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(stateDir, "state"), { recursive: true });
  fs.mkdirSync(reposDir, { recursive: true });
  fs.mkdirSync(path.join(reposDir, id), { recursive: true });
  try {
    fs.chmodSync(path.join(stateDir, ".claude"), 0o700);
  } catch {}
  // chown to 1000:1000 — best-effort; ignore if we lack CAP_CHOWN.
  try {
    fs.chownSync(projectRoot, 1000, 1000);
    walkChown(projectRoot, 1000, 1000);
  } catch (e) {
    // Non-fatal: on a misconfigured VM the operator can fix perms manually.
    console.warn(`[orchestrator] chown ${projectRoot} failed: ${e.message}`);
  }

  // 2. Render compose + Traefik fragments + opencode nginx config.
  const replacements = {
    PROJECT_ID: id,
    PROJECT_HOSTNAME: hostname,
    PROJECT_STATE_DIR: stateDir,
    PROJECT_REPOS_DIR: reposDir,
    PROJECT_CFG_DIR: projectCfgDir,
    OPENCODE_HOSTNAME: opencodeHostname,
    SAME_ORIGIN_SANDBOX_URL: sameOriginSandboxUrl,
    ADMIN_PUBLIC_URL,
    IMAGE_TAG,
  };
  writeFileAtomic(composeFile, renderTemplate(COMPOSE_TEMPLATE, replacements));
  writeFileAtomic(traefikFile, renderTemplate(TRAEFIK_TEMPLATE, replacements));
  writeFileAtomic(nginxOpencodeFile, renderTemplate(NGINX_OPENCODE_TEMPLATE, replacements));

  // 3. Bring the stack up. compose project name = sandbox-<id> so the
  //    network gets a predictable name (sandbox-<id>_default).
  try {
    dockerCompose(["-p", `sandbox-${id}`, "-f", composeFile, "up", "-d"]);
  } catch (err) {
    // Roll back filesystem artifacts so a failed creation isn't half-stuck.
    try {
      fs.rmSync(traefikFile, { force: true });
    } catch {}
    try {
      fs.rmSync(projectCfgDir, { recursive: true, force: true });
    } catch {}
    throw err;
  }

  // 4. Persist to DB.
  insertProject({
    id,
    name,
    hostname,
    state_dir: stateDir,
    repos_dir: reposDir,
    compose_file: composeFile,
    traefik_file: traefikFile,
  });

  // 5. Force Traefik to pick up the new dynamic file.
  nudgeTraefik();

  return getProject(id);
}

export async function deleteProjectStack(id, { wipeData = false } = {}) {
  const p = getProject(id);
  if (!p) throw new Error(`project '${id}' not found`);

  // 1. Stop + remove containers (and volumes if wipeData).
  const downArgs = ["-p", `sandbox-${id}`, "-f", p.compose_file, "down"];
  if (wipeData) downArgs.push("--volumes");
  try {
    dockerCompose(downArgs);
  } catch (err) {
    console.warn(`[orchestrator] compose down failed (continuing): ${err.message}`);
  }

  // 2. Remove Traefik route so the hostname stops resolving immediately.
  try {
    fs.rmSync(p.traefik_file, { force: true });
  } catch {}

  // 3. Remove generated config directory.
  try {
    fs.rmSync(path.dirname(p.compose_file), { recursive: true, force: true });
  } catch {}

  // 4. Optionally wipe persistent data (state + repos).
  if (wipeData) {
    try {
      fs.rmSync(path.join(PROJECTS_DATA_DIR, id), {
        recursive: true,
        force: true,
      });
    } catch (err) {
      console.warn(`[orchestrator] data wipe failed: ${err.message}`);
    }
  }

  // 5. Drop the DB row.
  dbDeleteProject(id);

  // 6. Force Traefik to drop the route.
  nudgeTraefik();
}

// Re-render compose/traefik/nginx files for an existing project against the
// current templates, without bringing the stack down. Useful after a
// platform upgrade that changed routing rules or hostnames.
export function reconcileProject(id) {
  const p = getProject(id);
  if (!p) throw new Error(`project '${id}' not found`);

  const projectCfgDir = path.dirname(p.compose_file);
  const nginxOpencodeFile = path.join(projectCfgDir, "nginx-opencode.conf");
  const opencodeHostname = deriveOpencodeHostname(p.hostname);
  const sameOriginSandboxUrl = deriveSameOriginSandboxUrl(opencodeHostname);

  const replacements = {
    PROJECT_ID: p.id,
    PROJECT_HOSTNAME: p.hostname,
    PROJECT_STATE_DIR: p.state_dir,
    PROJECT_REPOS_DIR: p.repos_dir,
    PROJECT_CFG_DIR: projectCfgDir,
    OPENCODE_HOSTNAME: opencodeHostname,
    SAME_ORIGIN_SANDBOX_URL: sameOriginSandboxUrl,
    ADMIN_PUBLIC_URL,
    IMAGE_TAG,
  };
  writeFileAtomic(p.compose_file, renderTemplate(COMPOSE_TEMPLATE, replacements));
  writeFileAtomic(p.traefik_file, renderTemplate(TRAEFIK_TEMPLATE, replacements));
  writeFileAtomic(nginxOpencodeFile, renderTemplate(NGINX_OPENCODE_TEMPLATE, replacements));

  // Recreate the nginx-opencode container so it re-reads its mounted config.
  // (compose up -d sees the unchanged image+volume and would no-op without
  // --force-recreate.)
  spawnSync("docker", ["compose", "-p", `sandbox-${p.id}`, "-f", p.compose_file, "up", "-d", "--force-recreate", "nginx-opencode"], {
    stdio: "pipe",
    encoding: "utf8",
  });
}

export async function stopProject(id) {
  const p = getProject(id);
  if (!p) throw new Error(`project '${id}' not found`);
  dockerCompose(["-p", `sandbox-${id}`, "-f", p.compose_file, "stop"]);
  updateProjectStatus(id, "stopped");
}

export async function startProject(id) {
  const p = getProject(id);
  if (!p) throw new Error(`project '${id}' not found`);
  dockerCompose(["-p", `sandbox-${id}`, "-f", p.compose_file, "start"]);
  updateProjectStatus(id, "active");
}

function walkChown(dir, uid, gid) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    fs.chownSync(full, uid, gid);
    if (entry.isDirectory()) walkChown(full, uid, gid);
  }
}
