# discord-monitor

A small always-on service that posts to Discord channels from two kinds of monitors:

- **Sentry monitors** post when a new error issue appears. Each monitor has its own named credential and Discord channel. They are defined in `config.yaml`.
- **Uptime monitors** are managed with the `/uptime` slash command. Each endpoint is checked on a schedule and a message is posted when it goes down, and again when it recovers.

It runs as one Node.js process in one Docker container, with state in a SQLite file. It only makes outbound connections, so it publishes no ports.

## Set up Discord (you do this)

1. In the Discord Developer Portal, create an application and add a bot. Keep the bot token private.
2. Invite the bot with the `bot` and `applications.commands` scopes and the **Send Messages** and **Embed Links** permissions.
3. Give the bot access to each channel it should post in.

No privileged intents are needed.

## Set up Sentry (you do this)

Create a read-only token that can read issues: **Settings > Developer Settings > Custom Integrations**, an internal integration with read access to events (`event:read`). A personal token with the same scope also works. An organization auth token made for CI source map uploads probably cannot read issues.

Use your organization's region host as `baseUrl` (for example `https://de.sentry.io` for the EU data region), not always `https://sentry.io`.

## Configure

```sh
cp config.example.yaml config.yaml   # guild id, allowed role ids, Sentry monitors, uptime settings
cp .env.example .env                 # DISCORD_TOKEN and one SENTRY_TOKEN_<NAME> per credential
chmod 600 .env
```

A monitor with `credential: example` reads its token from `SENTRY_TOKEN_EXAMPLE` (the name, upper-cased). Tokens are never accepted through Discord commands. To add a credential, edit `.env` and restart the container.

`config.yaml` and `.env` are git-ignored and are never copied into the image.

## Run

Check that Docker and Compose exist on the server first: `docker --version` and `docker compose version`.

```sh
docker compose up -d --build
docker compose logs -f
```

To use a published image instead of building, set `image:` in `docker-compose.yml` to `<dockerhub-user>/<image>:<version>` and remove the `build:` block, then `docker compose pull && docker compose up -d`.

Run exactly one instance. Two instances would both post every alert and run every check.

## Commands

All are under `/uptime` and need the Manage Server permission **and** one of the allowed roles in `config.yaml`:

| Command | What it does |
|---|---|
| `/uptime add url name [interval] [timeout] [channel]` | Add an endpoint. Alerts go to the channel the command ran in unless `channel` is given. |
| `/uptime remove name` | Remove an endpoint. |
| `/uptime list` | List endpoints. |
| `/uptime pause name`, `/uptime resume name` | Stop or restart checks. |
| `/uptime status` | Show each endpoint's state, last check, and days left on its certificate. |

An endpoint is **up** for any 2xx or 3xx response. Redirects are not followed, so a 301 or 302 counts as up. It is **down** after 3 failures in a row (a setting): a 4xx or 5xx, a timeout, a DNS failure, a refused or reset connection, or a TLS error.

For `https` endpoints the bot also posts one warning when the certificate has **14 days** or less left. Change this with `uptime.certWarningDays`; 0 turns it off. You get one message per certificate, and a renewed one is watched again. If several servers behind one name hold different certificates, a date earlier than one already warned about gets no message of its own. Only the certificate of the URL you added is checked, not that of a redirect target. A certificate that lives for less than 14 days triggers a warning after every renewal.

## Health and restarts

The bot writes a heartbeat file every minute **only while it is healthy** (connected to Discord and the uptime scheduler making progress). Docker's healthcheck reads that file's age and shows the container as `unhealthy` when it goes stale.

Plain Docker does not restart an `unhealthy` container; `restart: unless-stopped` only acts when the process exits. So the process also watches itself and exits when it has been unhealthy for 5 minutes, and Docker then restarts it. This covers a lost Discord connection or a stalled scheduler. If the whole Node event loop freezes, nothing inside the process can notice. To cover that case too, add an "autoheal" sidecar that restarts unhealthy containers.

## Safety notes

- Uptime checks refuse loopback, private, link-local (including `169.254.169.254`), and unspecified addresses, checked each time a connection is made. Add a hostname to `uptime.allowedHosts` only if you really need to monitor an internal host. The container can reach the Docker bridge, which is a private range, so it is covered.
- Uptime checks resolve DNS from inside the container, and the container uses the host's clock.
- Text from Sentry and from monitored URLs is escaped and truncated, and messages never ping anyone.
- If the server running this goes down, no alert is sent. Consider a heartbeat to an outside dead-man's-switch service (Sentry's free cron monitor, for example). This repo does not build one.

## Update

```sh
git pull
docker compose up -d --build        # or: docker compose pull && docker compose up -d
docker volume ls                    # the monitor-data volume (prefixed with the Compose project name) is kept
```

Then run `/uptime list` in Discord and confirm your endpoints are still there.

## Develop

```sh
npm ci
npm test            # node:test
npm run typecheck   # tsc --noEmit
npm start           # needs DISCORD_TOKEN, CONFIG_PATH and DATA_DIR
```

Node runs the TypeScript directly, so there is no build step. See `AGENTS.md` for the code rules.

## Publish an image

Create these in the GitHub repository settings: variables `DOCKERHUB_USERNAME` and `IMAGE_NAME`, and secret `DOCKERHUB_TOKEN` (a Docker Hub access token with only the permission it needs). Pushing a tag such as `v1.0.0` builds `linux/amd64` and `linux/arm64`, checks the image holds no secrets (`scripts/check-image.sh`), and pushes `1.0.0` and `latest`. Pull requests only build.
