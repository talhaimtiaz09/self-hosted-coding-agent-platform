// admin-cli — project CRUD from the command line.
//
// Invoke via:
//   docker exec admin-panel node /app/src/cli.js <command> [args]
//
// Commands:
//   seed                                       seed the default project row
//   list                                       list all projects
//   create --id <id> --name <name> --hostname <h>
//   delete --id <id> [--wipe-data]
//   start  --id <id>
//   stop   --id <id>

import { listProjects, getProject } from "./db.js";
import { createProject, deleteProjectStack, startProject, stopProject, reconcileProject } from "./orchestrator.js";

function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out[key] = true; // boolean flag
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function usage() {
  console.error(`admin-cli <command> [args]

  list
  create     --id <slug> --name <display> --hostname <fqdn>
  delete     --id <slug> [--wipe-data]
  start      --id <slug>
  stop       --id <slug>
  reconcile  [--id <slug>]    re-render compose/traefik/nginx from current
                              templates (without --id, runs for every project)
`);
  process.exit(2);
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd) usage();
  const flags = parseFlags(rest);

  switch (cmd) {
    case "list": {
      const rows = listProjects();
      if (rows.length === 0) {
        console.log("(no projects)");
        break;
      }
      const pad = (s, n) => String(s).padEnd(n);
      console.log(pad("ID", 16), pad("NAME", 20), pad("HOSTNAME", 40), "STATUS");
      for (const p of rows) {
        console.log(pad(p.id, 16), pad(p.name, 20), pad(p.hostname, 40), p.status);
      }
      break;
    }
    case "create": {
      if (!flags.id || !flags.name || !flags.hostname) usage();
      const p = await createProject({
        id: flags.id,
        name: flags.name,
        hostname: flags.hostname,
      });
      let opencodeHost;
      if (p.hostname.startsWith("sandbox-")) {
        opencodeHost = `opencode-${p.hostname.substring("sandbox-".length)}`;
      } else if (p.hostname.startsWith("sandbox.")) {
        opencodeHost = `opencode.${p.hostname.substring("sandbox.".length)}`;
      } else {
        opencodeHost = `opencode-${p.hostname}`;
      }
      console.log(`created project '${p.id}' (${p.hostname})`);
      console.log("");
      console.log("Next steps in Cloudflare (Public Hostnames on the tunnel):");
      console.log(`  ${p.hostname}`);
      console.log(`    -> http://<VM IP>:80`);
      console.log(`  ${opencodeHost}`);
      console.log(`    -> http://<VM IP>:80`);
      console.log("");
      console.log(`Sign in as the project's owner/admin, then open the Claude login terminal:`);
      console.log(`  ${process.env.ADMIN_PUBLIC_URL || "http://admin.localhost"}/admin/terminal/${p.id}/`);
      break;
    }
    case "delete": {
      if (!flags.id) usage();
      await deleteProjectStack(flags.id, { wipeData: !!flags["wipe-data"] });
      console.log(`deleted project '${flags.id}'${flags["wipe-data"] ? " (data wiped)" : ""}`);
      break;
    }
    case "start": {
      if (!flags.id) usage();
      await startProject(flags.id);
      console.log(`started project '${flags.id}'`);
      break;
    }
    case "stop": {
      if (!flags.id) usage();
      await stopProject(flags.id);
      console.log(`stopped project '${flags.id}'`);
      break;
    }
    case "reconcile": {
      const ids = flags.id ? [flags.id] : listProjects().map((p) => p.id);
      for (const id of ids) {
        try {
          reconcileProject(id);
          console.log(`reconciled '${id}'`);
        } catch (err) {
          console.error(`  '${id}' failed: ${err.message}`);
        }
      }
      // Single Traefik nudge after the batch so file-watcher picks all up.
      const { spawnSync } = await import("node:child_process");
      spawnSync("docker", ["restart", "traefik"], { stdio: "ignore" });
      break;
    }
    default:
      usage();
  }
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
