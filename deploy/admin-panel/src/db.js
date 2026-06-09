// SQLite handle + schema bootstrap + per-table query helpers.
// Imported by cli.js, server.js, orchestrator.js.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DB_PATH = process.env.ADMIN_DB_PATH || "/etc/sandbox-agent/admin/admin.db";

let _db = null;

export function db() {
  if (_db) return _db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  _db = new Database(DB_PATH);
  _db.pragma("journal_mode = WAL");
  _db.pragma("foreign_keys = ON");
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  _db.exec(schema);
  return _db;
}

// ---- projects --------------------------------------------------------------

export function listProjects() {
  return db().prepare("SELECT * FROM projects ORDER BY created_at ASC").all();
}

export function getProject(id) {
  return db().prepare("SELECT * FROM projects WHERE id = ?").get(id);
}

export function getProjectByHostname(hostname) {
  // Direct match: covers the stored sandbox hostname.
  const direct = db().prepare("SELECT * FROM projects WHERE hostname = ?").get(hostname);
  if (direct) return direct;
  // opencode-<proj>.* or opencode.<proj>.* — derived host. Convert to the
  // sandbox-equivalent and look that up so forward-auth can gate the
  // opencode UI by the same project's membership without storing a second
  // hostname column.
  const lookup = (sandboxHost) => db().prepare("SELECT * FROM projects WHERE hostname = ?").get(sandboxHost);
  if (hostname.startsWith("opencode-")) {
    const rest = hostname.substring("opencode-".length); // e.g. "jindo.example.com"
    const sandboxHost = `sandbox-${rest}`;
    const p = lookup(sandboxHost);
    if (p) return p;
  }
  if (hostname.startsWith("opencode.")) {
    const sandboxHost = `sandbox.${hostname.substring("opencode.".length)}`;
    const p = lookup(sandboxHost);
    if (p) return p;
  }
  return null;
}

export function insertProject(p) {
  db()
    .prepare(
      `INSERT INTO projects (id, name, hostname, status, state_dir, repos_dir, compose_file, traefik_file)
       VALUES (@id, @name, @hostname, @status, @state_dir, @repos_dir, @compose_file, @traefik_file)`,
    )
    .run({ status: "active", ...p });
}

export function updateProjectStatus(id, status) {
  db().prepare("UPDATE projects SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(status, id);
}

export function deleteProject(id) {
  db().prepare("DELETE FROM projects WHERE id = ?").run(id);
}

// ---- users -----------------------------------------------------------------

export function listUsers() {
  return db().prepare("SELECT id, username, email, is_admin, created_at FROM users ORDER BY id ASC").all();
}

export function getUserByUsername(username) {
  return db().prepare("SELECT * FROM users WHERE username = ?").get(username);
}

export function insertUser({ username, email = null, password_hash = null, is_admin = 0 }) {
  const info = db()
    .prepare("INSERT INTO users (username, email, password_hash, is_admin) VALUES (?, ?, ?, ?)")
    .run(username, email, password_hash, is_admin ? 1 : 0);
  return info.lastInsertRowid;
}

// ---- project_members -------------------------------------------------------

export function listMembers(projectId) {
  return db()
    .prepare(
      `SELECT u.id, u.username, u.email, pm.role, pm.added_at
       FROM project_members pm JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = ?
       ORDER BY pm.added_at ASC`,
    )
    .all(projectId);
}

export function listProjectsForUser(userId) {
  return db()
    .prepare(
      `SELECT p.* FROM projects p
       JOIN project_members pm ON pm.project_id = p.id
       WHERE pm.user_id = ?
       ORDER BY p.created_at ASC`,
    )
    .all(userId);
}

export function addMember(projectId, userId, role = "member") {
  db().prepare("INSERT OR REPLACE INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)").run(projectId, userId, role);
}

export function removeMember(projectId, userId) {
  db().prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(projectId, userId);
}

// ---- sessions --------------------------------------------------------------

export function insertSession({ id, user_id, expires_at }) {
  db().prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)").run(id, user_id, expires_at);
}

export function getSession(id) {
  return db()
    .prepare(
      `SELECT s.*, u.username, u.is_admin
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ? AND s.expires_at > CURRENT_TIMESTAMP`,
    )
    .get(id);
}

export function deleteSession(id) {
  db().prepare("DELETE FROM sessions WHERE id = ?").run(id);
}

export function purgeExpiredSessions() {
  return db().prepare("DELETE FROM sessions WHERE expires_at <= CURRENT_TIMESTAMP").run().changes;
}
