# Deployment Architecture

The deployment profile targets a single VM and uses Docker Compose plus Traefik.

```text
Traefik
  |-- admin host        -> admin-panel
  |-- sandbox hosts     -> sandbox-agent containers
  |-- opencode hosts    -> OpenCode web containers

Host state
  |-- /etc/sandbox-agent                 rendered config
  |-- /etc/sandbox-agent/projects        per-project compose and route files
  |-- /var/sandbox/projects/<id>/state   session/provider state
  |-- /var/sandbox/projects/<id>/repos   project repositories
```

Per-project stacks are rendered from the templates in `deploy/projects/`. Traefik reads dynamic route fragments from `/etc/sandbox-agent/traefik-dynamic`.

Use reserved `example.com` hostnames in examples only. Replace them with your own DNS and certificate management before deployment.
