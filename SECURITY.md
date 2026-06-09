# Security

## Supported Use

This repository is intended for learning, portfolio review, and controlled self-hosted experimentation. Treat it as infrastructure code that requires a full security review before any public or team deployment.

## Secrets Policy

Never commit:

- `.env` files with real values.
- Provider API keys or OAuth/session files.
- SSH keys, deploy keys, or VM passwords.
- Cloud tunnel credentials or tunnel IDs.
- Webhook URLs.
- Internal domains, private IP maps, or client-specific configuration.
- BrowserStack, Expo, GitLab, Slack, or other CI/service tokens.

Use `.env.example` and `deploy/.env.deploy.example` as templates only. Store real values in a password manager, host secret store, or masked CI variables.

## Provider Credentials

Provider credentials are bearer-equivalent secrets. This public version assumes bring-your-own credentials, per-user auth, per-project auth, or API-key based provider configuration. Do not use this project to share a personal AI subscription account across multiple users.

## Deployment Hardening Checklist

- Put the admin panel behind SSO, VPN, or a trusted private network.
- Restrict project routes with forward-auth or equivalent access control.
- Use SSH keys for deployment and disable password-based SSH where possible.
- Review any Docker socket mounts before exposing the control plane.
- Run containers with the least privilege practical for your use case.
- Scope provider credentials to the smallest possible user/project boundary.
- Enable audit logging for admin actions, project access, and credential events.
- Run secret scanning before every public push.

## Reporting Issues

For this public portfolio repository, open a GitHub issue without including secrets, tokens, hostnames, private URLs, or exploit payloads. If a report involves sensitive material, share only a redacted reproduction.
