// Server-rendered HTML for the admin panel.
//
// Theme: dark background (zinc-950 / zinc-900) with amber-400 as the
// single accent color. Geist Sans via Bunny Fonts for the chrome,
// system-mono for code. No build step — template literals + Tailwind CDN.

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function esc(s) {
  if (s === null || s === undefined) return "";
  return String(s).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

// ---- shared bits ----------------------------------------------------------

const TAILWIND_THEME_INIT = `
  tailwind.config = {
    theme: {
      extend: {
        fontFamily: {
          sans: ['Geist', 'ui-sans-serif', 'system-ui', '-apple-system', 'sans-serif'],
          mono: ['"Geist Mono"', 'ui-monospace', 'JetBrains Mono', 'monospace'],
        },
        colors: {
          accent: {
            DEFAULT: '#facc15',
            dark: '#ca8a04',
          },
        },
      },
    },
  };
`;

const GLOBAL_STYLES = `
  html, body { background: #09090b; }
  body { font-family: 'Geist', ui-sans-serif, system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
  .mono { font-family: 'Geist Mono', ui-monospace, monospace; }
  /* Subtle dotted grid background — adds depth without distraction */
  .bg-grid {
    background-image: radial-gradient(rgba(250, 204, 21, 0.04) 1px, transparent 1px);
    background-size: 24px 24px;
  }
  /* Yellow ring on focus, just enough for accessibility */
  input:focus, select:focus, button:focus-visible {
    outline: 2px solid rgba(250, 204, 21, 0.5);
    outline-offset: 1px;
  }
`;

function navLink(href, label, active = false) {
  return `<a href="${esc(href)}" class="text-sm px-2.5 py-1 rounded-md transition-colors ${
    active ? "bg-zinc-800 text-zinc-100" : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900"
  }">${esc(label)}</a>`;
}

function badge(text, kind = "neutral") {
  const styles = {
    accent: "bg-amber-400/10 text-amber-300 ring-1 ring-amber-400/30",
    success: "bg-emerald-500/10 text-emerald-300 ring-1 ring-emerald-500/30",
    danger: "bg-rose-500/10 text-rose-300 ring-1 ring-rose-500/30",
    neutral: "bg-zinc-800 text-zinc-300 ring-1 ring-zinc-700",
  }[kind];
  return `<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium ${styles}">${esc(text)}</span>`;
}

// ---- layout ---------------------------------------------------------------

export function layout({ title, user, body, error, flash, activeNav }) {
  const navItems = !user
    ? ""
    : user.is_admin
      ? `${navLink("/admin/", "Projects", activeNav === "projects")} ${navLink("/admin/users", "Users", activeNav === "users")}`
      : `${navLink("/portal/", "My projects", activeNav === "portal")}`;

  const userMenu = !user
    ? ""
    : `
      <form action="/admin/auth/logout" method="post" class="flex items-center gap-3 text-sm">
        <div class="text-right leading-tight">
          <div class="text-zinc-200">${esc(user.username)}</div>
          <div class="text-[11px] uppercase tracking-wider text-zinc-500">${user.is_admin ? "admin" : "member"}</div>
        </div>
        <button class="text-zinc-400 hover:text-amber-300 transition-colors px-2 py-1 rounded-md hover:bg-zinc-900">
          Sign out
        </button>
      </form>`;

  return `<!doctype html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title || "Sandbox")}</title>
<link rel="preconnect" href="https://fonts.bunny.net">
<link rel="stylesheet" href="https://fonts.bunny.net/css?family=geist:400,500,600,700|geist-mono:400,500&display=swap">
<script src="https://cdn.tailwindcss.com"></script>
<script>${TAILWIND_THEME_INIT}</script>
<style>${GLOBAL_STYLES}</style>
</head>
<body class="text-zinc-100 min-h-screen bg-grid">
  <header class="border-b border-zinc-900 bg-zinc-950/80 backdrop-blur-sm sticky top-0 z-10">
    <div class="max-w-6xl mx-auto px-6 py-3 flex items-center justify-between">
      <div class="flex items-center gap-6">
        <a href="${user && user.is_admin ? "/admin/" : "/portal/"}" class="flex items-center gap-2 font-semibold tracking-tight">
          <span class="inline-block h-2.5 w-2.5 rounded-full bg-amber-400 shadow-[0_0_12px_rgba(250,204,21,0.6)]"></span>
          <span class="text-zinc-100">Sandbox</span>
          <span class="text-zinc-500 text-sm font-normal">control plane</span>
        </a>
        <nav class="flex items-center gap-1">${navItems}</nav>
      </div>
      ${userMenu}
    </div>
  </header>

  <main class="max-w-6xl mx-auto px-6 py-10">
    ${
      flash
        ? `<div class="mb-5 px-4 py-2.5 rounded-md bg-emerald-500/10 text-emerald-200 ring-1 ring-emerald-500/30 text-sm flex items-center gap-2">
             <span class="text-emerald-400">✓</span>${esc(flash)}
           </div>`
        : ""
    }
    ${
      error
        ? `<div class="mb-5 px-4 py-2.5 rounded-md bg-rose-500/10 text-rose-200 ring-1 ring-rose-500/30 text-sm flex items-center gap-2">
             <span class="text-rose-400">!</span>${esc(error)}
           </div>`
        : ""
    }
    ${body}
  </main>
</body>
</html>`;
}

// ---- error page -----------------------------------------------------------
// Single template used for 403 / 404 / 401 etc. Caller picks the icon, the
// heading, the helpful paragraph, and any actions.
//
// Usage:
//   errorPage({
//     status: 403,
//     user,                // optional — adds the chrome / nav so the user
//                          //            knows which account they're using
//     icon: "lock",        // lock | search | warning
//     title: "Not a member",
//     message: "Ask an admin to add you to <code>jindo</code>.",
//     hints: ["…", "…"],   // optional bullet list of next steps
//     actions: [{ href: "/portal/", label: "Back to my projects" }],
//   })
const ERROR_ICONS = {
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="h-7 w-7">
           <rect x="4" y="11" width="16" height="10" rx="2"/>
           <path d="M8 11V7a4 4 0 0 1 8 0v4"/>
         </svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="h-7 w-7">
             <circle cx="11" cy="11" r="7"/>
             <path d="m20 20-3.5-3.5"/>
           </svg>`,
  warning: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="h-7 w-7">
              <path d="M12 3 2 21h20L12 3Z"/>
              <path d="M12 10v5"/>
              <circle cx="12" cy="18" r="0.6" fill="currentColor"/>
            </svg>`,
};

export function errorPage({ status, user, icon = "warning", title, message, hints = [], actions = [] }) {
  const iconSvg = ERROR_ICONS[icon] || ERROR_ICONS.warning;
  const tone =
    status === 404
      ? { ring: "ring-zinc-700", bg: "bg-zinc-800/40", fg: "text-zinc-400" }
      : status === 401
        ? { ring: "ring-amber-400/30", bg: "bg-amber-400/10", fg: "text-amber-300" }
        : { ring: "ring-rose-500/30", bg: "bg-rose-500/10", fg: "text-rose-300" };

  return layout({
    title: `${title} · Sandbox`,
    user,
    body: `
      <div class="max-w-lg mx-auto mt-10">
        <div class="bg-zinc-900/60 ring-1 ring-zinc-800 rounded-xl p-7 text-center">
          <div class="inline-flex items-center justify-center h-14 w-14 rounded-xl ${tone.bg} ring-1 ${tone.ring} ${tone.fg} mb-4">
            ${iconSvg}
          </div>
          <div class="text-[11px] uppercase tracking-[0.18em] text-zinc-500 mb-1">${status}</div>
          <h1 class="text-2xl font-semibold tracking-tight">${esc(title)}</h1>
          <p class="text-sm text-zinc-400 mt-3 leading-relaxed">${message}</p>

          ${
            hints.length
              ? `<ul class="mt-5 text-left text-sm text-zinc-400 space-y-2 max-w-md mx-auto">
                   ${hints
                     .map(
                       (h) => `
                     <li class="flex items-start gap-2.5">
                       <span class="mt-2 inline-block h-1 w-1 rounded-full bg-amber-400 shrink-0"></span>
                       <span>${h}</span>
                     </li>`,
                     )
                     .join("")}
                 </ul>`
              : ""
          }

          ${
            actions.length
              ? `<div class="mt-6 flex items-center justify-center gap-2">
                   ${actions
                     .map(
                       (a, i) =>
                         `<a href="${esc(a.href)}" class="${
                           i === 0
                             ? "bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold"
                             : "ring-1 ring-zinc-700 hover:ring-amber-400/40 text-zinc-200 hover:text-amber-300"
                         } text-sm rounded-md px-4 py-2 transition-colors">${esc(a.label)}</a>`,
                     )
                     .join("")}
                 </div>`
              : ""
          }
        </div>
      </div>`,
  });
}

// ---- pages ----------------------------------------------------------------

export function loginPage({ error, returnTo }) {
  return layout({
    title: "Sign in · Sandbox",
    body: `
      <div class="max-w-sm mx-auto mt-12">
        <div class="text-center mb-7">
          <div class="inline-flex items-center justify-center h-12 w-12 rounded-lg bg-amber-400/10 ring-1 ring-amber-400/30 mb-3">
            <span class="inline-block h-3 w-3 rounded-full bg-amber-400 shadow-[0_0_16px_rgba(250,204,21,0.8)]"></span>
          </div>
          <h1 class="text-xl font-semibold tracking-tight">Welcome to Sandbox</h1>
          <p class="text-sm text-zinc-500 mt-1">Agent control plane</p>
        </div>

        <div class="bg-zinc-900/70 ring-1 ring-zinc-800 rounded-xl p-6 shadow-2xl shadow-black/40">
          ${error ? `<div class="mb-4 px-3 py-2 rounded-md bg-rose-500/10 text-rose-200 ring-1 ring-rose-500/30 text-sm">${esc(error)}</div>` : ""}
          <form action="/admin/auth/login" method="post" class="space-y-4">
            <input type="hidden" name="return_to" value="${esc(returnTo || "/admin/")}">

            <label class="block">
              <span class="text-xs font-medium text-zinc-400 uppercase tracking-wider">Username</span>
              <input name="username" autocomplete="username" required autofocus
                     class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm placeholder-zinc-600 text-zinc-100 focus:border-amber-400/50">
            </label>

            <label class="block">
              <span class="text-xs font-medium text-zinc-400 uppercase tracking-wider">Password</span>
              <input name="password" type="password" autocomplete="current-password" required
                     class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm placeholder-zinc-600 text-zinc-100 mono focus:border-amber-400/50">
            </label>

            <button class="w-full bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold text-sm rounded-md py-2.5 transition-colors">
              Sign in
            </button>
          </form>
        </div>
      </div>`,
  });
}

export function projectsPage({ user, projects, flash, error, portalMode = false, defaultProjectZone = "example.com" }) {
  const rows = projects.length
    ? projects
        .map(
          (p) => `
        <a href="/admin/projects/${esc(p.id)}"
           class="group block bg-zinc-900/60 ring-1 ring-zinc-800 hover:ring-amber-400/40 hover:bg-zinc-900 rounded-lg p-4 transition-all">
          <div class="flex items-start justify-between gap-3 mb-3">
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <h3 class="font-semibold text-zinc-100 group-hover:text-amber-300 truncate">${esc(p.name)}</h3>
                ${badge(p.status, p.status === "active" ? "success" : "neutral")}
              </div>
              <div class="text-xs text-zinc-500 mono mt-0.5">${esc(p.id)}</div>
            </div>
            <span class="text-zinc-700 group-hover:text-amber-300 transition-colors">→</span>
          </div>
          <div class="text-xs text-zinc-400 mono truncate">${esc(p.hostname)}</div>
          <div class="text-[11px] text-zinc-600 mt-3">Created ${esc(p.created_at)}</div>
        </a>`,
        )
        .join("")
    : `<div class="col-span-full bg-zinc-900/40 ring-1 ring-zinc-800 rounded-lg p-10 text-center text-sm text-zinc-500">
         No projects yet.
       </div>`;

  return layout({
    user,
    flash,
    error,
    activeNav: portalMode ? "portal" : "projects",
    title: `${portalMode ? "My projects" : "Projects"} · Sandbox`,
    body: `
      <div class="flex items-end justify-between mb-7">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">${portalMode ? "My projects" : "Projects"}</h1>
          <p class="text-sm text-zinc-500 mt-1">${
            portalMode ? "Projects you're a member of." : `${projects.length} project${projects.length === 1 ? "" : "s"} across the VM.`
          }</p>
        </div>
        ${
          user.is_admin
            ? `<button onclick="document.getElementById('new-project').classList.toggle('hidden')"
                 class="bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold text-sm rounded-md px-3.5 py-2 transition-colors">
                 + New project
               </button>`
            : ""
        }
      </div>

      ${
        user.is_admin
          ? `
        <div id="new-project" class="hidden mb-7 bg-zinc-900/60 ring-1 ring-zinc-800 rounded-lg p-5">
          <h2 class="text-sm font-semibold text-zinc-100 mb-1">Create a project</h2>
          <p class="text-xs text-zinc-500 mb-4">
            Use single-level subdomains (<span class="mono text-amber-300">sandbox-&lt;id&gt;.&lt;zone&gt;</span>) — Cloudflare's free
            wildcard covers them. The opencode UI gets <span class="mono text-amber-300">opencode-&lt;id&gt;.&lt;zone&gt;</span> automatically.
          </p>
          <form id="new-project-form" action="/admin/projects" method="post" class="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm">
            <label class="block">
              <span class="text-xs font-medium text-zinc-400 uppercase tracking-wider">Project ID</span>
              <input id="np-id" name="id" required pattern="[a-z0-9-]+" placeholder="acme"
                     class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 mono text-zinc-100 placeholder-zinc-600">
            </label>
            <label class="block">
              <span class="text-xs font-medium text-zinc-400 uppercase tracking-wider">Display name</span>
              <input id="np-name" name="name" required placeholder="Acme Corp"
                     class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 text-zinc-100 placeholder-zinc-600">
            </label>
            <label class="block">
              <span class="text-xs font-medium text-zinc-400 uppercase tracking-wider">Sandbox hostname</span>
              <input id="np-host" name="hostname" required placeholder="sandbox-acme.${esc(defaultProjectZone)}"
                     class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 mono text-zinc-100 placeholder-zinc-600">
            </label>

            <div class="md:col-span-3 mt-1 bg-zinc-950/60 ring-1 ring-zinc-800 rounded-md px-4 py-3 text-xs">
              <div class="text-[11px] uppercase tracking-wider text-zinc-500 mb-2">DNS records you'll need to add in Cloudflare</div>
              <div class="space-y-1">
                <div class="flex items-center gap-3">
                  <span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-400/10 text-amber-300 ring-1 ring-amber-400/30">API</span>
                  <span id="np-preview-sandbox" class="mono text-zinc-300">sandbox-&lt;id&gt;.${esc(defaultProjectZone)}</span>
                </div>
                <div class="flex items-center gap-3">
                  <span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-400/10 text-amber-300 ring-1 ring-amber-400/30">UI</span>
                  <span id="np-preview-opencode" class="mono text-zinc-300">opencode-&lt;id&gt;.${esc(defaultProjectZone)}</span>
                </div>
              </div>
              <p class="mt-2 text-zinc-500">Both should point to <span class="mono text-zinc-300">http://&lt;VM IP&gt;:80</span> in the same Cloudflare tunnel.</p>
            </div>

            <div class="md:col-span-3 flex justify-end gap-2">
              <button type="button" id="np-cancel"
                      onclick="document.getElementById('new-project').classList.add('hidden')"
                      class="text-sm text-zinc-400 hover:text-zinc-200 px-3 py-2">Cancel</button>
              <button id="np-submit" class="bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold text-sm rounded-md px-4 py-2 transition-colors inline-flex items-center gap-2">
                <span id="np-submit-label">Create project</span>
              </button>
            </div>
          </form>

          <!-- Full-form overlay shown while containers are spinning up -->
          <div id="np-overlay" class="hidden fixed inset-0 z-50 bg-zinc-950/85 backdrop-blur-sm flex items-center justify-center">
            <div class="bg-zinc-900 ring-1 ring-zinc-800 rounded-xl p-8 max-w-sm text-center shadow-2xl shadow-black/60">
              <svg class="mx-auto h-10 w-10 text-amber-400 animate-spin" viewBox="0 0 24 24" fill="none">
                <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="2" opacity="0.25"/>
                <path d="M22 12a10 10 0 0 1-10 10" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
              </svg>
              <h3 class="mt-4 text-base font-semibold tracking-tight">Spinning up containers</h3>
              <p class="text-sm text-zinc-400 mt-2 leading-relaxed">
                Rendering the project's compose stack and starting <span class="mono text-amber-300">sandbox-agent</span>,
                <span class="mono text-amber-300">claude-creds</span>, <span class="mono text-amber-300">opencode-web</span>, and
                <span class="mono text-amber-300">nginx-opencode</span>. Takes about 10–20 seconds.
              </p>
            </div>
          </div>
        </div>
        <script>(function(){
          var ZONE = ${JSON.stringify(defaultProjectZone)};
          var formEl = document.getElementById('new-project-form');
          var idEl = document.getElementById('np-id');
          var hostEl = document.getElementById('np-host');
          var pSandbox = document.getElementById('np-preview-sandbox');
          var pOpencode = document.getElementById('np-preview-opencode');
          var submitBtn = document.getElementById('np-submit');
          var submitLbl = document.getElementById('np-submit-label');
          var cancelBtn = document.getElementById('np-cancel');
          var overlay = document.getElementById('np-overlay');
          if (!idEl || !hostEl) return;

          // ---- live hostname auto-fill + preview ----
          var hostEditedByUser = false;
          function derived(slug) { return slug ? 'sandbox-' + slug + '.' + ZONE : ''; }
          function opencodeFor(host) {
            if (!host) return 'opencode-<id>.' + ZONE;
            if (host.indexOf('sandbox-') === 0) return 'opencode-' + host.substring('sandbox-'.length);
            if (host.indexOf('sandbox.') === 0) return 'opencode.' + host.substring('sandbox.'.length);
            return 'opencode-' + host;
          }
          function refreshPreview() {
            var h = hostEl.value.trim();
            pSandbox.textContent = h || derived(idEl.value.trim()) || ('sandbox-<id>.' + ZONE);
            pOpencode.textContent = opencodeFor(h || derived(idEl.value.trim()));
          }
          hostEl.addEventListener('input', function() { hostEditedByUser = true; refreshPreview(); });
          idEl.addEventListener('input', function() {
            if (!hostEditedByUser) hostEl.value = derived(idEl.value.trim());
            refreshPreview();
          });
          refreshPreview();

          // ---- loading state on submit ----
          // Form posts back as a normal HTML POST; the server returns a 302
          // when done. While we wait, lock the form + show the overlay.
          formEl.addEventListener('submit', function() {
            submitBtn.disabled = true;
            cancelBtn.disabled = true;
            submitLbl.textContent = 'Creating…';
            submitBtn.classList.add('opacity-70', 'cursor-not-allowed');
            overlay.classList.remove('hidden');
          });
        })();</script>`
          : ""
      }

      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        ${rows}
      </div>`,
  });
}

export function projectDetailPage({ user, project, members, allUsers, flash, error }) {
  const memberRows = members.length
    ? members
        .map(
          (m) => `
        <tr class="border-t border-zinc-800">
          <td class="px-4 py-3 text-sm">
            <div class="font-medium text-zinc-100">${esc(m.username)}</div>
            ${m.email ? `<div class="text-xs text-zinc-500 mono">${esc(m.email)}</div>` : ""}
          </td>
          <td class="px-4 py-3 text-sm">${badge(m.role, m.role === "owner" ? "accent" : "neutral")}</td>
          <td class="px-4 py-3 text-right">
            ${
              user.is_admin
                ? `<form action="/admin/projects/${esc(project.id)}/members/${m.id}/remove" method="post" class="inline">
                     <button class="text-rose-400 hover:text-rose-300 text-sm transition-colors">Remove</button>
                   </form>`
                : ""
            }
          </td>
        </tr>`,
        )
        .join("")
    : `<tr><td colspan="3" class="px-4 py-6 text-sm text-zinc-500 text-center">No members yet.</td></tr>`;

  const memberIds = new Set(members.map((m) => m.id));
  const addCandidates = allUsers.filter((u) => !memberIds.has(u.id));
  const ttydUrl = `/admin/terminal/${project.id}/`;
  const sandboxParts = project.hostname.split(".");
  let opencodeHost;
  if (sandboxParts[0].startsWith("sandbox-")) {
    opencodeHost = [`opencode-${sandboxParts[0].substring("sandbox-".length)}`, ...sandboxParts.slice(1)].join(".");
  } else if (sandboxParts[0] === "sandbox") {
    opencodeHost = ["opencode", ...sandboxParts.slice(1)].join(".");
  } else {
    opencodeHost = `opencode-${project.hostname}`;
  }
  const opencodeUrl = `https://${opencodeHost}/`;
  const backHref = user.is_admin ? "/admin/" : "/portal/";

  return layout({
    user,
    flash,
    error,
    activeNav: user.is_admin ? "projects" : "portal",
    title: `${project.name} · Sandbox`,
    body: `
      <div class="mb-5">
        <a href="${backHref}" class="text-sm text-zinc-500 hover:text-amber-300 transition-colors">← Projects</a>
      </div>

      <div class="bg-zinc-900/60 ring-1 ring-zinc-800 rounded-xl p-6 mb-6">
        <div class="flex items-start justify-between gap-4 mb-5">
          <div class="min-w-0">
            <div class="flex items-center gap-3 mb-1.5">
              <h1 class="text-2xl font-semibold tracking-tight">${esc(project.name)}</h1>
              ${badge(project.status, project.status === "active" ? "success" : "neutral")}
            </div>
            <div class="text-sm text-zinc-500 mono">${esc(project.id)} · ${esc(project.hostname)}</div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <a href="${esc(opencodeUrl)}" target="_blank"
               class="inline-flex items-center gap-1.5 bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold text-sm rounded-md px-3.5 py-2 transition-colors">
              Open opencode <span class="text-xs">↗</span>
            </a>
            <a href="${esc(ttydUrl)}" target="_blank"
               class="inline-flex items-center gap-1.5 ring-1 ring-zinc-700 hover:ring-amber-400/40 text-zinc-200 hover:text-amber-300 text-sm rounded-md px-3.5 py-2 transition-colors">
              Claude login <span class="text-xs">↗</span>
            </a>
          </div>
        </div>

        <dl class="grid grid-cols-2 md:grid-cols-4 gap-x-6 gap-y-4 text-sm pt-5 border-t border-zinc-800">
          <div>
            <dt class="text-[11px] uppercase tracking-wider text-zinc-500">State dir</dt>
            <dd class="mono text-xs text-zinc-300 mt-1 truncate" title="${esc(project.state_dir)}">${esc(project.state_dir)}</dd>
          </div>
          <div>
            <dt class="text-[11px] uppercase tracking-wider text-zinc-500">Repos dir</dt>
            <dd class="mono text-xs text-zinc-300 mt-1 truncate" title="${esc(project.repos_dir)}">${esc(project.repos_dir)}</dd>
          </div>
          <div>
            <dt class="text-[11px] uppercase tracking-wider text-zinc-500">Created</dt>
            <dd class="text-zinc-300 mt-1">${esc(project.created_at)}</dd>
          </div>
          <div>
            <dt class="text-[11px] uppercase tracking-wider text-zinc-500">Members</dt>
            <dd class="text-zinc-300 mt-1">${members.length}</dd>
          </div>
        </dl>
      </div>

      <div class="bg-zinc-900/60 ring-1 ring-zinc-800 rounded-xl overflow-hidden mb-6">
        <div class="flex items-center justify-between px-5 py-3.5 border-b border-zinc-800">
          <h2 class="text-sm font-semibold text-zinc-100">Members</h2>
          <span class="text-xs text-zinc-500">${members.length} of ${allUsers.length} user${allUsers.length === 1 ? "" : "s"}</span>
        </div>
        <table class="w-full text-left">
          <thead class="text-[11px] uppercase tracking-wider text-zinc-500">
            <tr>
              <th class="px-4 py-2 font-medium">User</th>
              <th class="px-4 py-2 font-medium">Role</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${memberRows}</tbody>
        </table>
        ${
          user.is_admin && addCandidates.length > 0
            ? `
        <form action="/admin/projects/${esc(project.id)}/members" method="post"
              class="flex items-end gap-2 p-4 border-t border-zinc-800 bg-zinc-950/40">
          <label class="block text-sm flex-1">
            <span class="text-[11px] uppercase tracking-wider text-zinc-500">Add member</span>
            <select name="user_id" required
                    class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100">
              ${addCandidates.map((u) => `<option value="${u.id}">${esc(u.username)}${u.email ? ` — ${esc(u.email)}` : ""}</option>`).join("")}
            </select>
          </label>
          <label class="block text-sm">
            <span class="text-[11px] uppercase tracking-wider text-zinc-500">Role</span>
            <select name="role"
                    class="mt-1.5 block rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 text-sm text-zinc-100">
              <option value="member">member</option>
              <option value="owner">owner</option>
            </select>
          </label>
          <button class="bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold text-sm rounded-md px-3.5 py-2 transition-colors">
            Add
          </button>
        </form>`
            : ""
        }
      </div>

      ${
        user.is_admin
          ? `
      <div class="bg-rose-500/5 ring-1 ring-rose-500/30 rounded-xl p-5">
        <h2 class="text-sm font-semibold text-rose-200 mb-1">Danger zone</h2>
        <p class="text-sm text-rose-300/70 mb-3">
          Tears down all containers for this project, removes the Traefik routes, and (with the box checked)
          wipes credentials + repos under <span class="mono text-rose-200">${esc(project.repos_dir.replace("/repos", ""))}</span>.
        </p>
        <form action="/admin/projects/${esc(project.id)}/delete" method="post"
              onsubmit="return confirm('Delete project ${esc(project.id)}? This cannot be undone.')"
              class="flex items-center gap-4">
          <label class="text-sm text-rose-200 flex items-center gap-2">
            <input type="checkbox" name="wipe_data" value="1" class="accent-rose-500"> Also wipe data
          </label>
          <button class="bg-rose-500 hover:bg-rose-400 text-white text-sm font-semibold rounded-md px-3.5 py-2 transition-colors">
            Delete project
          </button>
        </form>
      </div>`
          : ""
      }`,
  });
}

export function usersPage({ user, users, flash, error }) {
  const rows = users
    .map(
      (u) => `
      <tr class="border-t border-zinc-800">
        <td class="px-4 py-3 text-sm">
          <div class="font-medium text-zinc-100">${esc(u.username)}</div>
        </td>
        <td class="px-4 py-3 text-sm text-zinc-400 mono">${esc(u.email || "")}</td>
        <td class="px-4 py-3 text-sm">${u.is_admin ? badge("admin", "accent") : badge("member", "neutral")}</td>
        <td class="px-4 py-3 text-sm text-zinc-500">${esc(u.created_at)}</td>
      </tr>`,
    )
    .join("");

  return layout({
    user,
    flash,
    error,
    activeNav: "users",
    title: "Users · Sandbox",
    body: `
      <div class="flex items-end justify-between mb-7">
        <div>
          <h1 class="text-2xl font-semibold tracking-tight">Users</h1>
          <p class="text-sm text-zinc-500 mt-1">${users.length} user${users.length === 1 ? "" : "s"} on this VM.</p>
        </div>
      </div>

      ${
        user.is_admin
          ? `
      <div class="mb-7 bg-zinc-900/60 ring-1 ring-zinc-800 rounded-xl p-5">
        <h2 class="text-sm font-semibold text-zinc-100 mb-4">Add a user</h2>
        <form action="/admin/users" method="post" class="grid grid-cols-1 md:grid-cols-4 gap-3 text-sm items-end">
          <label class="block">
            <span class="text-[11px] uppercase tracking-wider text-zinc-500">Username</span>
            <input name="username" required pattern="[a-z0-9._-]+"
                   class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 mono text-zinc-100">
          </label>
          <label class="block">
            <span class="text-[11px] uppercase tracking-wider text-zinc-500">Email</span>
            <input name="email" type="email"
                   class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 text-zinc-100">
          </label>
          <label class="block">
            <span class="text-[11px] uppercase tracking-wider text-zinc-500">Password</span>
            <input name="password" type="password" required minlength="8"
                   class="mt-1.5 block w-full rounded-md bg-zinc-950 border border-zinc-800 px-3 py-2 mono text-zinc-100">
          </label>
          <label class="flex items-center gap-2 text-sm text-zinc-200 py-2.5">
            <input type="checkbox" name="is_admin" value="1" class="accent-amber-400">
            <span>Admin</span>
          </label>
          <div class="md:col-span-4 flex justify-end">
            <button class="bg-amber-400 hover:bg-amber-300 text-zinc-950 font-semibold text-sm rounded-md px-4 py-2 transition-colors">
              Add user
            </button>
          </div>
        </form>
      </div>`
          : ""
      }

      <div class="bg-zinc-900/60 ring-1 ring-zinc-800 rounded-xl overflow-hidden">
        <table class="w-full text-left">
          <thead class="text-[11px] uppercase tracking-wider text-zinc-500">
            <tr>
              <th class="px-4 py-3 font-medium">User</th>
              <th class="px-4 py-3 font-medium">Email</th>
              <th class="px-4 py-3 font-medium">Role</th>
              <th class="px-4 py-3 font-medium">Joined</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`,
  });
}
