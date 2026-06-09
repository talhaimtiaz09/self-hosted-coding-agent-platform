// admin-panel HTTP server. Phase 3: auth + project/user/membership UI.
// Routes use the `/admin/...` prefix directly so absolute URLs in forms and
// links match what the user sees in the browser (Traefik does NOT strip the
// prefix on the admin route).
//
// Phase 4 adds /admin/api/forward-auth as the real Traefik forward-auth
// integration; a stub is here today so the route plumbing is in place.

import fs from "node:fs";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";

import {
  listProjects,
  getProject,
  getProjectByHostname,
  listUsers,
  getUserByUsername,
  insertUser,
  listMembers,
  addMember,
  removeMember,
  insertSession,
  getSession,
  deleteSession,
  purgeExpiredSessions,
} from "./db.js";
import { createProject, deleteProjectStack } from "./orchestrator.js";
import { hashPassword, verifyPassword, randomToken } from "./password.js";
import { loginPage, projectsPage, projectDetailPage, usersPage, errorPage } from "./html.js";

const PORT = parseInt(process.env.PORT || "8001", 10);
const SESSION_COOKIE = "admin_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

// If set, the session cookie carries Domain=<value> so it's visible across
// every hostname under that parent (admin + project hosts). Without this
// the cookie is host-only and Traefik forward-auth on project hostnames
// can't see the admin login, so project access can't be gated by session.
//
// Example: ADMIN_COOKIE_DOMAIN=sandbox.example.com lets the same session
// gate admin.example.com and sandbox-acme.example.com.
const COOKIE_DOMAIN = process.env.ADMIN_COOKIE_DOMAIN || undefined;

// Public URL of the admin panel (e.g. http://admin.localhost). Used to
// build absolute redirects from /admin/api/forward-auth so the user's
// browser is sent to a publicly resolvable hostname, not the internal
// docker service name (`admin-panel:8001`) that Traefik calls.
const ADMIN_PUBLIC_URL = (process.env.ADMIN_PUBLIC_URL || "").replace(/\/+$/, "");

// Default Cloudflare zone the admin UI suggests for new project hostnames.
// Pre-fills the form as the user types the project id; they can override.
// Falls back to "<vm-zone>.example.com" if unset so the placeholder still
// communicates the shape.
const DEFAULT_PROJECT_ZONE = process.env.DEFAULT_PROJECT_ZONE || "example.com";

// Bootstrap: ensure the admin user exists. (No more default-project seed —
// the legacy single-tenant stack is gone; every project lives in the DB
// only after explicit `admin-cli create` / "+ New project".)
bootstrapAdmin();

function bootstrapAdmin() {
  const existing = listUsers();
  if (existing.length > 0) return;
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    console.warn("[admin-panel] no users in DB and ADMIN_USERNAME/ADMIN_PASSWORD not set — set both and restart to bootstrap the first admin");
    return;
  }
  insertUser({
    username,
    email: process.env.ADMIN_EMAIL || null,
    password_hash: hashPassword(password),
    is_admin: 1,
  });
  console.log(`[admin-panel] bootstrapped admin user '${username}'`);
}

// ---- session helpers ------------------------------------------------------

function currentUser(c) {
  const sid = getCookie(c, SESSION_COOKIE);
  if (!sid) return null;
  const row = getSession(sid);
  if (!row) return null;
  return { id: row.user_id, username: row.username, is_admin: !!row.is_admin };
}

function setSessionCookie(c, sessionId) {
  setCookie(c, SESSION_COOKIE, sessionId, {
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
    maxAge: SESSION_TTL_MS / 1000,
    ...(COOKIE_DOMAIN ? { domain: COOKIE_DOMAIN } : {}),
  });
}

function requireAuth(c, next) {
  const u = currentUser(c);
  if (!u) {
    return c.redirect(`/admin/login?return_to=${encodeURIComponent(c.req.path)}`, 302);
  }
  c.set("user", u);
  return next();
}

function requireAdmin(c, next) {
  const u = currentUser(c);
  if (!u) {
    return c.redirect(`/admin/login?return_to=${encodeURIComponent(c.req.path)}`, 302);
  }
  if (!u.is_admin) {
    return c.html(
      errorPage({
        status: 403,
        user: u,
        icon: "lock",
        title: "Admin only",
        message: `This action requires an admin account, and <strong>${u.username}</strong> isn't one.`,
        hints: [
          "Switch to an admin account, or ask one of the admins to do it for you.",
          "If you only need to use a project you're already a member of, head back to your projects.",
        ],
        actions: [
          { href: "/portal/", label: "Back to my projects" },
          { href: "/admin/auth/logout", label: "Sign out" },
        ],
      }),
      403,
    );
  }
  c.set("user", u);
  return next();
}

// ---- app ------------------------------------------------------------------

const app = new Hono();

app.get("/admin/healthz", (c) => c.text("ok\n"));

// ---- auth ----

app.get("/admin/login", (c) => {
  const error = c.req.query("error");
  const returnTo = c.req.query("return_to") || "/admin/";
  if (currentUser(c)) return c.redirect(returnTo, 302);
  return c.html(loginPage({ error, returnTo }));
});

app.post("/admin/auth/login", async (c) => {
  const form = await c.req.formData();
  const username = String(form.get("username") || "").trim();
  const password = String(form.get("password") || "");
  let returnTo = String(form.get("return_to") || "");
  const user = getUserByUsername(username);
  if (!user || !user.password_hash || !verifyPassword(password, user.password_hash)) {
    return c.html(loginPage({ error: "Invalid username or password", returnTo }), 401);
  }
  const sid = randomToken();
  insertSession({
    id: sid,
    user_id: user.id,
    expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
  });
  setSessionCookie(c, sid);
  // Default landing depends on role: admins -> admin dashboard, regular
  // users -> their portal. An explicit return_to (e.g. set by forward-auth)
  // always wins so the user lands where they were trying to go.
  if (!returnTo || returnTo === "/admin/" || returnTo === "/admin") {
    returnTo = user.is_admin ? "/admin/" : "/portal/";
  }
  return c.redirect(returnTo, 302);
});

app.post("/admin/auth/logout", (c) => {
  const sid = getCookie(c, SESSION_COOKIE);
  if (sid) deleteSession(sid);
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.redirect("/admin/login", 302);
});

// ---- dashboards ----
//
// /admin/  is admin-only — non-admins are bounced to /portal/.
// /portal/ is the post-login landing page for everyone else; lists the
// projects the user is a member of with a link into the per-project view.

app.get("/admin/", requireAuth, (c) => {
  const user = c.get("user");
  if (!user.is_admin) return c.redirect("/portal/", 302);
  return c.html(
    projectsPage({
      user,
      projects: listProjects(),
      defaultProjectZone: DEFAULT_PROJECT_ZONE,
      flash: c.req.query("ok"),
      error: c.req.query("error"),
    }),
  );
});

app.get("/portal/", requireAuth, (c) => {
  const user = c.get("user");
  const projects = user.is_admin ? listProjects() : listProjects().filter((p) => listMembers(p.id).some((m) => m.id === user.id));
  return c.html(
    projectsPage({
      user,
      projects,
      defaultProjectZone: DEFAULT_PROJECT_ZONE,
      flash: c.req.query("ok"),
      error: c.req.query("error"),
      portalMode: true,
    }),
  );
});

// Per-project view: admins and project members both land here. Non-members
// (and signed-out users) get 403/redirect. The page links to opencode (via
// the public per-project hostname) and to the Claude login terminal under
// this same admin host.
app.get("/admin/projects/:id", requireAuth, (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const project = getProject(id);
  if (!project) {
    return c.html(
      errorPage({
        status: 404,
        user,
        icon: "search",
        title: "Project not found",
        message: `Nothing here under <code class="mono text-zinc-200 bg-zinc-800 px-1.5 py-0.5 rounded">${id}</code>. It may have been deleted, or the URL might be wrong.`,
        hints: ["Double-check the project id (it's the slug, not the display name).", "If the project was just created, give it a few seconds and reload."],
        actions: [{ href: user.is_admin ? "/admin/" : "/portal/", label: "Back to projects" }],
      }),
      404,
    );
  }
  const members = listMembers(id);
  if (!user.is_admin && !members.some((m) => m.id === user.id)) {
    return c.html(
      errorPage({
        status: 403,
        user,
        icon: "lock",
        title: "Not a member",
        message: `You're signed in as <strong>${user.username}</strong>, but you aren't a member of <code class="mono text-zinc-200 bg-zinc-800 px-1.5 py-0.5 rounded">${project.id}</code>. Only members can open it.`,
        hints: [
          "Ask an admin to add you as a member of this project from the project page.",
          "If you think you should already have access, try signing out and back in to refresh your session.",
        ],
        actions: [
          { href: "/portal/", label: "Back to my projects" },
          { href: "/admin/auth/logout", label: "Sign out" },
        ],
      }),
      403,
    );
  }
  return c.html(
    projectDetailPage({
      user,
      project,
      members,
      allUsers: listUsers(),
      flash: c.req.query("ok"),
      error: c.req.query("error"),
    }),
  );
});

// ---- project CRUD (admin only) ----

app.post("/admin/projects", requireAdmin, async (c) => {
  const form = await c.req.formData();
  const id = String(form.get("id") || "").trim();
  const name = String(form.get("name") || "").trim();
  const hostname = String(form.get("hostname") || "").trim();
  try {
    await createProject({ id, name, hostname });
    return c.redirect(`/admin/projects/${encodeURIComponent(id)}?ok=Created`, 302);
  } catch (err) {
    return c.redirect(`/admin/?error=${encodeURIComponent(err.message)}`, 302);
  }
});

app.post("/admin/projects/:id/delete", requireAdmin, async (c) => {
  const id = c.req.param("id");
  const form = await c.req.formData();
  const wipeData = !!form.get("wipe_data");
  try {
    await deleteProjectStack(id, { wipeData });
    return c.redirect(`/admin/?ok=Deleted ${id}`, 302);
  } catch (err) {
    return c.redirect(`/admin/projects/${encodeURIComponent(id)}?error=${encodeURIComponent(err.message)}`, 302);
  }
});

// ---- users (admin only for writes; list visible to everyone signed in) ----

app.get("/admin/users", requireAuth, (c) => {
  const user = c.get("user");
  return c.html(
    usersPage({
      user,
      users: listUsers(),
      flash: c.req.query("ok"),
      error: c.req.query("error"),
    }),
  );
});

app.post("/admin/users", requireAdmin, async (c) => {
  const form = await c.req.formData();
  const username = String(form.get("username") || "").trim();
  const email = String(form.get("email") || "").trim() || null;
  const password = String(form.get("password") || "");
  const is_admin = !!form.get("is_admin");
  if (!username || !password) {
    return c.redirect("/admin/users?error=username and password required", 302);
  }
  try {
    insertUser({
      username,
      email,
      password_hash: hashPassword(password),
      is_admin: is_admin ? 1 : 0,
    });
    return c.redirect(`/admin/users?ok=Added ${username}`, 302);
  } catch (err) {
    return c.redirect(`/admin/users?error=${encodeURIComponent(err.message)}`, 302);
  }
});

// ---- membership ----

app.post("/admin/projects/:id/members", requireAdmin, async (c) => {
  const id = c.req.param("id");
  const form = await c.req.formData();
  const userId = parseInt(String(form.get("user_id") || "0"), 10);
  const role = String(form.get("role") || "member");
  if (!userId) {
    return c.redirect(`/admin/projects/${encodeURIComponent(id)}?error=user required`, 302);
  }
  addMember(id, userId, role);
  return c.redirect(`/admin/projects/${encodeURIComponent(id)}?ok=Member added`, 302);
});

app.post("/admin/projects/:id/members/:userId/remove", requireAdmin, (c) => {
  const id = c.req.param("id");
  const userId = parseInt(c.req.param("userId"), 10);
  removeMember(id, userId);
  return c.redirect(`/admin/projects/${encodeURIComponent(id)}?ok=Removed`, 302);
});

// ---- forward-auth: Traefik calls this for every protected project request ----
//
// Traefik forwards the original request's headers (Host, Path, Method,
// Cookie, …) and treats our response status as the verdict:
//   2xx -> proceed to upstream
//   any other -> our response goes back to the client verbatim
// So a 302 redirect to /admin/login works as the "no session, please sign in"
// path; the client follows, signs in, and the cookie covers later requests.
//
// Inputs from Traefik (set by the forwardAuth middleware):
//   X-Forwarded-Host    the public hostname the client hit
//   X-Forwarded-Uri     the original request path + query
//   X-Forwarded-Proto   http/https
//   Cookie              the original request cookie
//
// Checks:
//   1. session cookie present + non-expired
//   2. project exists for X-Forwarded-Host
//   3. user is admin OR a member of that project
function forwardAuthLoginUrl(host, uri, proto) {
  const returnTo = `${proto}://${host}${uri || "/"}`;
  // Send the user to the admin host login. After they sign in there, the
  // cookie (scoped to ADMIN_COOKIE_DOMAIN) will let this very forward-auth
  // call succeed on the next request.
  //
  // We need an ABSOLUTE URL because Traefik forwards the 302 back to the
  // browser verbatim — Hono's default `c.redirect("/admin/login...")` would
  // resolve against the inbound request's host header (`admin-panel:8001`,
  // the internal docker service name) which the browser can't reach.
  if (!ADMIN_PUBLIC_URL) {
    console.warn("[admin-panel] forward-auth: ADMIN_PUBLIC_URL not set — login redirect will use internal hostname");
    return `/admin/login?return_to=${encodeURIComponent(returnTo)}`;
  }
  return `${ADMIN_PUBLIC_URL}/admin/login?return_to=${encodeURIComponent(returnTo)}`;
}

// Claude credentials status for a project. The per-project nginx-opencode
// proxies /_claude_status to this URL so the in-opencode banner can poll
// it same-origin (no CORS, no preflight) while still going through the
// session-cookie check.
app.get("/admin/api/claude-status/:projectId", requireAuth, (c) => {
  const user = c.get("user");
  const projectId = c.req.param("projectId");
  const project = getProject(projectId);
  if (!project) return c.json({ ok: false, error: "no such project" }, 404);
  if (!user.is_admin) {
    const members = listMembers(projectId);
    if (!members.some((m) => m.id === user.id)) {
      return c.json({ ok: false, error: "not a member" }, 403);
    }
  }
  // The credentials file path is fixed by the per-project compose template:
  // /var/sandbox/projects/<id>/state/.claude/.credentials.json
  const credsPath = `${project.state_dir}/.claude/.credentials.json`;
  let payload = {
    logged_in: false,
    expired: false,
    expires_at: null,
    expires_in_ms: null,
    scopes: [],
    subscription: null,
    error: null,
  };
  try {
    const raw = fs.readFileSync(credsPath, "utf8");
    const data = JSON.parse(raw).claudeAiOauth || {};
    const now = Date.now();
    const expiresAt = data.expiresAt || 0;
    const expired = expiresAt > 0 && expiresAt < now;
    payload = {
      logged_in: !!data.accessToken && !expired,
      expired,
      expires_at: expiresAt || null,
      expires_in_ms: expiresAt > 0 ? Math.max(0, expiresAt - now) : null,
      scopes: data.scopes || [],
      subscription: data.subscriptionType || null,
      error: null,
    };
  } catch (err) {
    payload.error = err.code === "ENOENT" ? "not_logged_in" : err.message;
  }
  return c.json({ ok: true, project_id: projectId, ...payload });
});

app.get("/admin/api/forward-auth", (c) => {
  const host = c.req.header("x-forwarded-host") || c.req.header("host") || "";
  const uri = c.req.header("x-forwarded-uri") || "/";
  const proto = c.req.header("x-forwarded-proto") || "http";

  const user = currentUser(c);
  if (!user) {
    return c.redirect(forwardAuthLoginUrl(host, uri, proto), 302);
  }

  const project = getProjectByHostname(host);
  if (!project) {
    return c.html(
      errorPage({
        status: 404,
        user,
        icon: "search",
        title: "No project here",
        message: `Nothing's mapped to <code class="mono text-zinc-200 bg-zinc-800 px-1.5 py-0.5 rounded">${host}</code> on this VM.`,
        hints: [
          "Check the hostname — it should match a project's sandbox or opencode URL.",
          "If you just created the project, the Cloudflare DNS record may not have propagated yet.",
        ],
        actions: [{ href: user.is_admin ? "/admin/" : "/portal/", label: "Back to projects" }],
      }),
      404,
    );
  }

  if (user.is_admin) return c.text("ok\n");

  const members = listMembers(project.id);
  if (!members.some((m) => m.id === user.id)) {
    return c.html(
      errorPage({
        status: 403,
        user,
        icon: "lock",
        title: "Not a member",
        message: `You're signed in as <strong>${user.username}</strong>, but you aren't a member of <code class="mono text-zinc-200 bg-zinc-800 px-1.5 py-0.5 rounded">${project.id}</code>. Only members can use this project.`,
        hints: ["Ask an admin to add you to this project.", "If you have multiple accounts, sign out and back in with the one that has access."],
        actions: [
          { href: "/portal/", label: "Back to my projects" },
          { href: "/admin/auth/logout", label: "Sign out" },
        ],
      }),
      403,
    );
  }

  return c.text("ok\n");
});

// ---- forward-auth-portal: gates /admin/terminal/<project>/ ttyd routes
// on the admin host by membership of <project>. Traefik forwards the URL,
// we extract the project id from /admin/terminal/<id>/... and check.
app.get("/admin/api/forward-auth-portal", (c) => {
  const host = c.req.header("x-forwarded-host") || c.req.header("host") || "";
  const uri = c.req.header("x-forwarded-uri") || "/";
  const proto = c.req.header("x-forwarded-proto") || "http";

  const m = uri.match(/^\/admin\/terminal\/([a-z0-9-]+)(?:\/|$)/);
  if (!m) return c.text("bad path", 400);
  const projectId = m[1];

  const user = currentUser(c);
  if (!user) return c.redirect(forwardAuthLoginUrl(host, uri, proto), 302);
  if (user.is_admin) return c.text("ok\n");

  const project = getProject(projectId);
  if (!project) {
    return c.html(
      errorPage({
        status: 404,
        user,
        icon: "search",
        title: "Project not found",
        message: `No project <code class="mono text-zinc-200 bg-zinc-800 px-1.5 py-0.5 rounded">${projectId}</code> on this VM. The URL might be stale.`,
        actions: [{ href: "/portal/", label: "Back to my projects" }],
      }),
      404,
    );
  }
  const members = listMembers(projectId);
  if (!members.some((m) => m.id === user.id)) {
    return c.html(
      errorPage({
        status: 403,
        user,
        icon: "lock",
        title: "Not a member",
        message: `You're signed in as <strong>${user.username}</strong>, but you can't open the Claude login terminal for <code class="mono text-zinc-200 bg-zinc-800 px-1.5 py-0.5 rounded">${projectId}</code>. Only members can.`,
        hints: ["Ask an admin to add you to this project first."],
        actions: [
          { href: "/portal/", label: "Back to my projects" },
          { href: "/admin/auth/logout", label: "Sign out" },
        ],
      }),
      403,
    );
  }
  return c.text("ok\n");
});

// ---- legacy redirect: /admin → /admin/ ----

app.get("/admin", (c) => c.redirect("/admin/", 301));
app.get("/portal", (c) => c.redirect("/portal/", 301));
app.get("/", (c) => c.redirect("/admin/", 302));

// ---- hourly session sweep ----
setInterval(
  () => {
    try {
      const dropped = purgeExpiredSessions();
      if (dropped > 0) console.log(`[admin-panel] purged ${dropped} expired sessions`);
    } catch (err) {
      console.error("[admin-panel] session sweep failed:", err);
    }
  },
  60 * 60 * 1000,
);

serve({ fetch: app.fetch, port: PORT }, (info) => {
  console.log(`[admin-panel] listening on :${info.port}`);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log(`[admin-panel] ${sig} — shutting down`);
    process.exit(0);
  });
}
