# Known Limitations

- This is not a hardened multi-tenant service.
- Docker socket access in the control plane is highly privileged.
- Filesystem separation is project-oriented, not a strict security sandbox.
- Provider credential flows need a production-grade secret store for real teams.
- The OpenCode compatibility layer tracks expected client behavior and may need updates as OpenCode changes.
- The included VM deployment is intentionally simple and does not replace infrastructure-as-code, SSO, audit logging, or centralized secrets management.
- Browser-accessible terminals should not be exposed without strong authentication and network restrictions.
