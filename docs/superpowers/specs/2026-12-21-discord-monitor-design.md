# Discord monitor bot: design

Date: 2026-12-21. Status: approved. Rules for agents: `AGENTS.md`.

## Intent

One small internal service, run in Docker on the user's Ubuntu server, that posts to Discord channels from two kinds of monitors:

1. **Sentry monitors** post when a new error issue appears.
2. **Uptime monitors** are managed with slash commands, checked on a schedule, and post when an endpoint goes down.

**Why it exists.** The first deployment's Sentry organization is on the free Developer plan, which has no Discord integration, and its one free uptime monitor cannot cover the user's endpoints. Sentry's API is open on every plan, so polling replaces the integration. Slash commands need a bot with a long-lived connection, so a scheduled CI job cannot do this.

**Universal.** Nothing in code, defaults, or tests names a specific organization or its projects. The first real configuration is supplied at runtime through config.

## Goals

- Post each new Sentry issue once, to the right channel, without flooding on first run.
- Alert once when an endpoint goes down, and once when it recovers, with few false alarms.
- Run unattended: restart after crash or reboot, restart when hung, keep state across rebuilds.
- Stay small: one process, one container, one SQLite file.

## Non-goals

- Not a product: no web UI, no multi-tenant support, no billing, no user accounts.
- No multi-server support. One Discord server only.
- No tokens through Discord commands. No `/sentry add` in version one.
- No custom headers, auth, or request bodies on uptime checks in version one.
- No private registry and no Kubernetes or other orchestrator. The only publish target is the user's public Docker Hub.
- No outside heartbeat or dead-man's-switch in version one. It is suggested to the user, not built.

## Anti-goals (failures even if it technically works)

- A secret ends up in the image, repo, database, logs, or Discord.
- An issue title can ping `@everyone`, or text from Sentry or a monitored URL is treated as an instruction.
- The uptime feature lets someone make the server reach loopback, private, or metadata addresses.
- Two instances run and every alert posts twice.
- A restart re-posts old issues or forgets the endpoint list.

## Constraints

- Node.js with discord.js, one process, no other runtime. TypeScript (see calls below).
- The repo is public, with a generic name, and the Docker image is published to the user's public Docker Hub. So the repo and every image layer must contain no secret, no real guild, role, or channel id, no real issue content, and no real endpoint. All real values arrive at runtime through the env file and a mounted `config.yaml`.
- Outbound connections only. No published ports.
- Secrets arrive at runtime through an `env_file` outside the repo or Docker secrets. Config and database hold credential names only.
- The server has no console access. Do not change it without the user's go-ahead, and put a failsafe before any risky change. Check that Docker is installed there first.
- Discord setup (application, bot, invite, channel access) and Sentry token creation are done by the user. Never ask for secrets in chat.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. One Node process with a gateway connection** (chosen) | Always-on process, state in SQLite, simple to run in Compose. Slash commands and polling in one place. | Chosen. |
| B. Public HTTPS interactions endpoint plus separate workers | No gateway, but needs a public endpoint, TLS, and signature checks. More parts to run and expose. | Rejected. Adds an inbound port for no gain. |
| C. Scheduled GitHub Actions job | No server to run, but cannot receive slash commands, and the shortest interval is 5 minutes. | Rejected. Cannot do either feature. |

Language: the user chose Node with discord.js over .NET and Python, to keep things simple and have a mature Discord library.

## Architecture

One process, three parts sharing one SQLite store. `sentry/` and `uptime/` never import discord.js. They hand a plain notification object to a small interface that `discord/` implements. Each part is testable without Discord, and a Discord library change touches one folder.

```
src/
  index.ts            entry: load config, wire parts, start, shut down cleanly
  config/             env + config-file loading and validation
  db/                 connection, migrations, one repository per table
  discord/
    client.ts         login, send by channel id, 429 / Retry-After handling
    commands/         one file per slash command
    permissions.ts    guild + role allowlist check
    format.ts         embeds, truncation, mention escaping
  sentry/             API client, poller, issue filters, issue to notification
  uptime/
    checker.ts        one check: GET, no redirects, size cap, timeout
    ssrf-guard.ts     refuses private/link-local addresses at connect time
    state.ts          up / down / paused, consecutive-failure logic
    scheduler.ts      per-endpoint intervals
  shared/             logger, text sanitizing, heartbeat file
test/                 mirrors src/
docs/                 design docs, update steps
Dockerfile
docker-compose.yml
.env.example
config.example.yaml
```

Tables: `credentials` (name only), `sentry_monitors`, `announced_issues`, `uptime_endpoints`, `uptime_state`.

## Decisions made with the user

- Node.js and discord.js, run as one process.
- Structured under `src/` by part, not one folder.
- One Discord server only.
- Docker and Docker Compose on the Ubuntu server (chosen by the user).

## Calls made by the assistant (user accepted these)

- **TypeScript** with Node's built-in type stripping, so there is no build step. Verify against the pinned Node version. If that is not workable, fall back to a minimal build step.
- **SQLite:** `node:sqlite` if the pinned Node version supports it without flags. Otherwise `better-sqlite3`.
- **Sentry monitors** are defined in `config.yaml`. Uptime endpoints are added with slash commands.
- **Recovery messages** are on by default (a setting). No hourly reminders by default.
- **Tests** use `node:test`.

## Behavior

### Sentry monitors

A monitor is: name, base URL (the organization's region host, for example `https://de.sentry.io` for the EU data region), organization slug, one or more project slugs, credential name, Discord channel id, and filters (minimum level, include or exclude regressions).

1. Poll unresolved issues per project, newest first. Check the current API reference before relying on a path or parameter.
2. Compare with `announced_issues` (monitor id plus Sentry issue id) and post only new issues. Announce a regression if the filter allows.
3. First run for a monitor records existing issues without posting.
4. One message per issue: project, level, title, first seen, event count, link. Many new at once become one summary. Handle HTTP 429 with `Retry-After`.
5. On a Sentry or Discord failure: log, leave the item unannounced so it retries, do not crash.

Credentials are named. The token for credential `EXAMPLE` is read from the env var `SENTRY_TOKEN_EXAMPLE`. Adding a credential is an operator step: edit the env file, restart the container. The token must be a read-only internal integration (or personal) token. The CI source-map upload token likely cannot read issues. Verify against the Sentry docs.

### Uptime monitors

Commands (guild commands, one server): `/uptime add url name [interval] [timeout]` with optional `channel` override (default is the channel the command ran in), `remove`, `list`, `pause`, `resume`, `status`.

- Up is any 2xx or 3xx status. Redirects are not followed. State this in the command help.
- Down is 4xx or 5xx, timeout (default 10 s), DNS failure, refused or reset connection, or TLS error.
- Defaults: interval 60 s (minimum 30), `GET`, read only a small part of the body, plain generic `User-Agent`.
- Declare down after 2 or 3 consecutive failures (a setting, default 3). Post once on the change to down: name, URL, reason, time. Post a recovery message on the change back to up with the outage duration.
- State is `up`, `down`, or `paused`.

### Access control

One guild id and a list of role ids in `config.yaml`. Commands set `default_member_permissions` (Manage Server) **and** code checks the guild and role allowlist. Commands from other guilds are ignored.

### SSRF protection

`http` and `https` only. Resolve the host and refuse loopback, private, link-local (including `169.254.169.254`), and unspecified addresses by default, checked at connection time and not only at add time. An explicit allowlist setting may permit internal hosts. Limit endpoints per guild and response bytes read. The container can reach the Docker bridge, which is a private range, so the same refusal covers it. Test that the bot cannot reach the bridge gateway or the host's other services.

### Untrusted data

Truncate Sentry and endpoint text, escape Discord formatting and mentions, and set allowed mentions to none. For Sentry issues, post only title, counts, and link.

## Container

- Single service, `restart: unless-stopped`, no ports, no replicas above 1.
- SQLite on a named volume or bind mount on a local filesystem.
- Small image, pinned base version, non-root, read-only root filesystem with only the data volume writable.
- `json-file` logging with `max-size` and `max-file`.
- Healthcheck reads the age of a heartbeat file the bot writes every minute.
- Secrets via `env_file` outside the repo (`.env.example` lists names only) or Docker secrets.
- Uptime checks resolve DNS from inside the container. Containers share the host clock.
- Document updating: pull, rebuild, `docker compose up -d`, confirm the volume kept its data.
- `config.yaml` is mounted into the container at runtime. It is never copied into the image. The repo ships only `config.example.yaml` with placeholder values, and `.dockerignore` excludes `.env*` and real config.

### Publishing to Docker Hub

- The image is public, so it must work for anyone who pulls it: generic name, no organization-specific defaults, README says how to configure it.
- A GitHub Actions workflow builds the image on every pull request (no push) and pushes to Docker Hub only on a version tag.
- Tags: the version (for example `1.0.0`) and `latest`. The server's Compose file pins a version, not `latest`.
- Platforms: build `linux/amd64` and `linux/arm64`, since the server's architecture is not recorded. Drop one if the user confirms the server's architecture.
- Docker Hub credentials are a repository secret in GitHub, created by the user as a **Docker Hub access token with only the permission it needs**. The assistant never asks for it in chat and never writes it into a file. The Docker Hub username and image name are repository variables or workflow inputs, not hard-coded.
- Add standard OCI labels (source repo URL, license, version). The repo's LICENSE applies to the image.
- Before each publish, the workflow checks that the built image contains no `.env`, `config.yaml`, or token-shaped strings.
- Pushing an image is outward-facing and hard to undo (pulled copies persist). The assistant does not push, tag, or trigger a publish without the user's go-ahead.

## Left to the builder

- Exact `config.yaml` schema and validation errors.
- Migration approach for SQLite.
- Message and embed layout.
- Scheduler details (jitter, concurrency limit for checks).
- Choice of HTTP client, as long as the connect-time address check is enforced.
- Per-guild endpoint limit and response size cap values.
- Logger choice.

## Open items for the user

- **Repo name and visibility:** decided. The repo is public with a generic name. The image goes to the user's public Docker Hub.
- **Docker Hub username and image name**, and the access token as a GitHub secret. The user supplies these when the publish workflow is set up.
- **Server CPU architecture**, to decide whether the arm64 build is needed.
- **Guild id and role ids**, supplied at setup in `config.yaml`.
- **Outside heartbeat.** If the server is down, no alert is sent. Suggested fix is a heartbeat to an outside service. Not built unless the user agrees.
- **Uptime endpoints** are the user's to add after deploy with `/uptime add`. The assistant adds none.
