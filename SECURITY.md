# Security policy

## Reporting a vulnerability

Do not open a public issue containing credentials, tokens, private logs, or exploit details.
Use GitHub's private vulnerability reporting for this repository when available.

## Deployment boundary

CodexUI exposes control of a Codex process and its host filesystem. Protect every remotely
reachable deployment with Cloudflare Access or an equivalent authenticated gateway. Do not
expose port 5999 directly to the internet.

- CodexUI listens on 127.0.0.1 unless `--host` says otherwise. It refuses to listen on any
  other address, or to open its quick tunnel (`--tunnel`), without a password.
- Connections from the host itself count as signed in, except while the quick tunnel runs.
  A reverse proxy or tunnel on the host therefore arrives as local, and the built-in
  password does not protect it: put the gateway's own sign-in in front.
- The `Host` header never counts as proof that a request is local.
- Browsers on the host can reach CodexUI too, so it refuses changes and WebSocket
  connections that another website's page sends (Fetch Metadata and `Origin`), and any
  browser request for a host name it doesn't know. That stops cross-site requests and
  DNS rebinding. localhost, IP addresses, the computer's own name and the host of
  `CODEXUI_PUBLIC_BASE_URL` are known; add others to `CODEXUI_ALLOWED_HOSTS`.
- Restrict direct LAN or private-overlay access to trusted clients.

## Secret handling

- Never commit a populated `.env` file, OAuth token, API key, private key, or Codex `auth.json`.
- Keep runtime secrets in a user-owned env file outside the repository with mode `600`.
- Keep managed credentials such as Codex and Google OAuth tokens in their native per-user stores.
- Review `.env.example` and `deployment/` changes carefully to ensure they contain placeholders only.
