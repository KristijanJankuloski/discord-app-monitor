# Discord Monitor Bot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Node.js process in one Docker container that posts new Sentry issues and endpoint downtime to Discord channels, with uptime endpoints managed by slash commands.

**Architecture:** `sentry/` and `uptime/` produce plain `Notification` objects and hand them to a `Notifier` interface. `discord/` implements `Notifier` and the slash commands. State lives in one SQLite file. Config comes from `config.yaml` plus env vars.

**Tech Stack:** Node.js (current LTS, pinned in Task 1), TypeScript run by Node's type stripping (no build step), discord.js, `yaml`, `node:sqlite` (fallback `better-sqlite3`), `node:test`, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-21-discord-monitor-design.md`. Agent rules: `AGENTS.md`.

## Global Constraints

- Repo is public, name generic. Nothing naming a specific organization in code, defaults, tests, or `*.example.*` files. No real guild, role, channel id, endpoint, or issue content anywhere.
- Never commit or bake in a secret. Secrets: `DISCORD_TOKEN`, `SENTRY_TOKEN_<NAME>` (credential name upper-cased). Config and DB hold credential names only. No token ever logged.
- TypeScript restrictions imposed by type stripping: relative imports end in `.ts`, `import type` for types, no `enum`, no namespaces, no constructor parameter properties. `tsconfig.json` sets `erasableSyntaxOnly`, `verbatimModuleSyntax`, `noEmit`, `strict`.
- Up = any 2xx or 3xx. Redirects are **not** followed. Down = 4xx/5xx, timeout, DNS failure, refused/reset, TLS error.
- Uptime defaults: interval 60 s, minimum 30 s, timeout 10 s, failure threshold 3, method `GET`, plain generic `User-Agent`, no custom headers or credentials.
- Only `http` and `https`. Refuse loopback, private, link-local (incl. `169.254.169.254`), unspecified addresses, checked at connection time. `allowedHosts` setting is the only override.
- Every Discord message sets allowed mentions to none, truncates and escapes untrusted text. Sentry issues post only title, level, project, first seen, count, link.
- Commands: `default_member_permissions` = Manage Server **and** a code check of guild id plus role ids. Other guilds and DMs are ignored.
- No published ports, one instance, restart `unless-stopped`, non-root, read-only root filesystem, log rotation, heartbeat healthcheck.
- Commit messages: one line, past tense, no body, no attribution. **Commit steps run only if the user has asked for commits.** Never push, tag, or trigger a publish without the user's go-ahead.
- Plan's own choices (spec left open): `maxEndpoints` 25, `maxBodyBytes` 16384, Sentry poll interval 120 s, summary when more than 5 new issues in one poll, logs via `console` JSON lines.

## Review Focus

1. URL forms that bypass or leak: `http://127.0.0.1`, `http://[::ffff:127.0.0.1]`, `http://2130706433`, `http://localhost`, a hostname that resolves to `10.x`, and `http://user:pass@host` (rejected so credentials never reach Discord or logs). Owned by Task 7.
2. Discord send fails (deleted channel, missing permission, outage): no crash, the item is retried, nothing is half-recorded. Owned by Tasks 6 and 8.
3. Sentry titles like `@everyone`, `[x](http://evil)`, `**bold**`, empty, or 5000 chars: no ping, no active link, truncated. Owned by Task 5.
4. Restart in the middle of things: an outage already announced is not announced again; a baselined monitor with zero issues is not re-baselined; announced issues are not re-posted. Owned by Tasks 4, 6, 8.
5. Sentry returns 401, 429, empty, or malformed JSON: no crash, nothing announced, token absent from logs. Owned by Task 6.

---

## File Structure

```
package.json  tsconfig.json  .gitignore  .dockerignore  .env.example  config.example.yaml
Dockerfile  docker-compose.yml  README.md
.github/workflows/ci.yml  .github/workflows/release.yml
src/index.ts  src/notifier.ts  src/healthcheck.ts
src/config/{types,load}.ts
src/db/{database,migrations,monitors,announced,uptime-repo}.ts
src/shared/{logger,sanitize,heartbeat}.ts
src/sentry/{client,poller}.ts
src/uptime/{ssrf-guard,checker,state,scheduler}.ts
src/discord/{client,format,permissions,interactions}.ts  src/discord/commands/uptime.ts
test/ (mirrors src/)
```

---

### Task 1: Scaffold and runtime check

**Files:** Create `package.json`, `tsconfig.json`, `.gitignore`, `.dockerignore`, `.env.example`, `src/index.ts` (stub), `test/smoke.test.ts`.

**Interfaces:** Produces npm scripts `test` (`node --test "test/**/*.test.ts"`), `typecheck` (`tsc --noEmit`), `start` (`node src/index.ts`). Records the pinned Node version and the SQLite driver choice in `AGENTS.md` Stack section.

- [ ] **Step 1:** Run `node --version`. Pick the current LTS from nodejs.org; if the installed Node is not it, tell the user before continuing. Set `engines.node` in `package.json`.
- [ ] **Step 2:** Write `test/smoke.test.ts`: imports `DatabaseSync` from `node:sqlite`, opens `:memory:`, creates a table, inserts and reads a row. Run `npm test`. Expected: PASS without `--experimental-*` flags. If it needs a flag or warns as unusable, switch to `better-sqlite3` and record that.
- [ ] **Step 3:** Verify type stripping: `node src/index.ts` runs a stub containing `import type` and an annotated function. Expected: runs with no flag.
- [ ] **Step 4:** Add dependencies `discord.js`, `yaml`; dev `typescript`, `@types/node`. `.gitignore` lists `node_modules`, `.env*` (except `.env.example`), `config.yaml`, `data/`. `.dockerignore` lists the same plus `.git`, `docs`, `test`. `.env.example` lists `DISCORD_TOKEN`, `SENTRY_TOKEN_EXAMPLE`, `CONFIG_PATH`, `DATA_DIR` with empty values.
- [ ] **Step 5:** `npm run typecheck` passes. Commit: `Added project scaffold`.

### Task 2: Shared utilities

**Files:** Create `src/shared/logger.ts`, `src/shared/heartbeat.ts`, `src/healthcheck.ts`; tests `test/shared/logger.test.ts`, `test/shared/heartbeat.test.ts`.

**Interfaces:** Produces
- `interface Logger { info(msg: string, fields?: Record<string, unknown>): void; warn(...): void; error(...): void }`
- `createLogger(secrets: string[], write?: (line: string) => void): Logger` (JSON lines; replaces each non-empty secret with `[redacted]` in the final line)
- `startHeartbeat(filePath: string, intervalMs: number): () => void` (writes now, then every interval; returns stop)
- `heartbeatFresh(filePath: string, maxAgeMs: number, nowMs: number): boolean`

- [ ] **Step 1:** Tests: `logger redacts secrets in message and fields`, `logger ignores empty secrets`; `heartbeatFresh is true for a fresh file`, `false for an old file`, `false for a missing file` (temp dir).
- [ ] **Step 2:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 3:** `src/healthcheck.ts` calls `heartbeatFresh(process.env.DATA_DIR + '/heartbeat', 180_000, Date.now())` and exits 0 or 1.
- [ ] **Step 4:** Commit: `Added logger and heartbeat`.

### Task 3: Config loading

**Files:** Create `src/config/types.ts`, `src/config/load.ts`, `config.example.yaml`; test `test/config/load.test.ts`.

**Interfaces:** Produces (in `types.ts`)
```ts
export type Level = 'debug' | 'info' | 'warning' | 'error' | 'fatal';
export interface SentryMonitorConfig { name: string; baseUrl: string; organization: string; projects: string[]; credential: string; channelId: string; minLevel: Level; includeRegressions: boolean }
export interface UptimeSettings { maxEndpoints: number; failureThreshold: number; defaultIntervalSeconds: number; minIntervalSeconds: number; defaultTimeoutSeconds: number; maxBodyBytes: number; recoveryMessages: boolean; allowedHosts: string[] }
export interface Config { discordToken: string; guildId: string; allowedRoleIds: string[]; dataDir: string; sentryPollSeconds: number; sentryMonitors: SentryMonitorConfig[]; sentryTokens: Record<string, string>; uptime: UptimeSettings }
```
and `loadConfig(env: NodeJS.ProcessEnv, configPath: string): Config`, `collectSecrets(config: Config): string[]`. Errors name the missing variable, never its value.

- [ ] **Step 1:** Tests (write YAML to a temp file): `loads a valid config and applies defaults` (interval 60, min 30, timeout 10, threshold 3, recovery true, poll 120, maxEndpoints 25, maxBodyBytes 16384), `fails when DISCORD_TOKEN is missing`, `fails naming SENTRY_TOKEN_X when a monitor's credential has no env var`, `rejects empty allowedRoleIds`, `rejects a minimum interval below 30`, `rejects a monitor with no projects`, `rejects non-numeric guild id`.
- [ ] **Step 2:** Run, expect FAIL. Implement with hand-written validation. Env var for credential `x` is `SENTRY_TOKEN_X`. Run, expect PASS.
- [ ] **Step 3:** `config.example.yaml` with placeholders (`guildId: "000000000000000000"`, `credential: example`, `baseUrl: https://sentry.example.com`). Add a test that loads it with a fake env and succeeds.
- [ ] **Step 4:** Commit: `Added config loading`.

### Task 4: Database

**Files:** Create `src/db/database.ts`, `migrations.ts`, `monitors.ts`, `announced.ts`, `uptime-repo.ts`; tests `test/db/*.test.ts` (use `:memory:`).

**Interfaces:** Consumes `SentryMonitorConfig`. Produces
```ts
export type Db = DatabaseSync;                                   // database.ts
export function openDatabase(path: string): Db;                  // runs migrations via PRAGMA user_version
export function syncMonitors(db: Db, monitors: SentryMonitorConfig[]): Map<string, number>; // name -> id; upserts by name, records credential names, never deletes
export function isBaselined(db: Db, monitorId: number): boolean;
export function markBaselined(db: Db, monitorId: number): void;
export function getAnnounced(db: Db, monitorId: number, issueId: string): { regressionKey: string | null } | undefined;
export function recordAnnounced(db: Db, monitorId: number, issueId: string, regressionKey: string | null): void;
export interface EndpointRow { id: number; name: string; url: string; channelId: string; intervalSeconds: number; timeoutSeconds: number; paused: boolean }
export interface EndpointState { status: 'up' | 'down' | 'paused'; consecutiveFailures: number; lastCheckedAt: number | null; lastReason: string | null; downSince: number | null; downNotified: boolean }
export function addEndpoint(db: Db, e: Omit<EndpointRow, 'id' | 'paused'>): EndpointRow;  // throws on duplicate name (case-insensitive)
export function removeEndpoint(db: Db, name: string): boolean;
export function listEndpoints(db: Db): Array<{ endpoint: EndpointRow; state: EndpointState }>;
export function getEndpoint(db: Db, name: string): EndpointRow | undefined;
export function countEndpoints(db: Db): number;
export function setPaused(db: Db, endpointId: number, paused: boolean): void;   // pause sets status 'paused'; resume resets to 'up', failures 0
export function saveState(db: Db, endpointId: number, state: EndpointState): void;
export function dueEndpoints(db: Db, nowMs: number): Array<{ endpoint: EndpointRow; state: EndpointState }>; // not paused, lastCheckedAt null or older than interval
```
Tables: `credentials(name)`, `sentry_monitors(id, name UNIQUE, baselined)`, `announced_issues(monitor_id, issue_id, regression_key, announced_at, PK(monitor_id, issue_id))`, `uptime_endpoints`, `uptime_state`.

- [ ] **Step 1:** Tests: `migrations are idempotent when opened twice`; `syncMonitors keeps ids stable across calls`; `baselined survives reopen and is per monitor`; `getAnnounced returns undefined then the key after recordAnnounced`; `addEndpoint rejects duplicate names ignoring case`; `removeEndpoint deletes state too`; `dueEndpoints skips paused and not-yet-due`; `saveState round-trips downNotified`.
- [ ] **Step 2:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 3:** Commit: `Added database layer`.

### Task 5: Notifier contract and Discord formatting

**Files:** Create `src/notifier.ts`, `src/shared/sanitize.ts`, `src/discord/format.ts`; tests `test/shared/sanitize.test.ts`, `test/discord/format.test.ts`.

**Interfaces:** Produces
```ts
export type Notification =
  | { kind: 'sentry-issue'; channelId: string; monitorName: string; projectSlug: string; level: string; title: string; firstSeen: Date; eventCount: number; url: string }
  | { kind: 'sentry-summary'; channelId: string; monitorName: string; total: number; items: Array<{ projectSlug: string; level: string; title: string; url: string }> }
  | { kind: 'uptime-down'; channelId: string; name: string; url: string; reason: string; at: Date }
  | { kind: 'uptime-up'; channelId: string; name: string; url: string; downForMs: number; at: Date };
export interface Notifier { send(notification: Notification): Promise<void> } // rejects on failure
// sanitize.ts
export function truncate(text: string, max: number): string;     // adds '…' when cut, never exceeds max
export function escapeDiscord(text: string): string;             // escapes * _ ~ ` | > [ ] ( ) # \ and neutralises @ mentions and <@…> / <#…> forms
// format.ts
export function renderNotification(n: Notification): { embeds: APIEmbed[]; allowedMentions: { parse: [] } };
```

- [ ] **Step 1:** Tests: `escapeDiscord neutralises @everyone and @here`, `escapes markdown links so [x](http://evil) is not active`, `escapes <@123> user mentions`, `truncate never exceeds max`, `empty title renders a placeholder`, `renderNotification sets allowedMentions.parse to []`, `a 5000 char title fits Discord's embed limits`, `summary lists at most 10 items and states the total`, `uptime-down embed contains name, url, reason and a Discord timestamp`, `uptime-up shows a human duration`.
- [ ] **Step 2:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 3:** Commit: `Added notifier contract and formatting`.

### Task 6: Sentry client and poller

**Files:** Create `src/sentry/client.ts`, `src/sentry/poller.ts`; tests `test/sentry/client.test.ts`, `test/sentry/poller.test.ts`.

**Interfaces:** Consumes `Db`, `Notifier`, `Logger`, `SentryMonitorConfig`, db functions from Task 4. Produces
```ts
export interface SentryIssue { id: string; title: string; level: string; firstSeen: string; lastSeen: string; count: number; permalink: string; projectSlug: string; regressed: boolean }
export interface SentryClient { listUnresolvedIssues(projectSlug: string): Promise<SentryIssue[]> } // throws on non-2xx, bad JSON
export function createSentryClient(opts: { baseUrl: string; token: string; organization: string; fetchFn?: typeof fetch; timeoutMs?: number }): SentryClient;
export function pollMonitor(deps: { db: Db; monitor: SentryMonitorConfig; monitorId: number; client: SentryClient; notifier: Notifier; log: Logger; summaryThreshold: number }): Promise<void>; // never throws
export function startSentryPolling(jobs: Array<Parameters<typeof pollMonitor>[0]>, intervalSeconds: number): () => void; // no overlapping runs; returns stop
```

- [ ] **Step 1:** Read the current Sentry API reference for listing project issues (endpoint, auth header, query for unresolved, `Link` pagination, response fields, how regression shows). Put the doc URL in a comment at the top of `client.ts`. Adjust field mapping to the real response. If a scope is needed, record which in `README` for Task 14.
- [ ] **Step 2:** Client tests with a stub `fetchFn`: `sends Bearer token and requests unresolved issues`, `maps fields to SentryIssue`, `throws on 401`, `throws on malformed JSON`, `throws on 429 without crashing the caller`, `error messages never contain the token`.
- [ ] **Step 3:** Poller tests with an in-memory db, stub client and recording notifier: `first poll baselines and posts nothing`, `second poll posts only the new issue`, `a baselined monitor with zero issues stays baselined after reopen`, `issues below minLevel are skipped`, `more than summaryThreshold new issues posts one summary`, `a regressed issue is announced once when includeRegressions is true and never when false`, `notifier failure leaves the issue unrecorded and the next poll retries it`, `client failure logs and does not throw or record`, `keys on issue id, not title`.
- [ ] **Step 4:** Run, expect FAIL. Implement. Derive `regressionKey` from the field that changes per regression (decided in Step 1). Record an issue only after `notifier.send` resolves. Run, expect PASS.
- [ ] **Step 5:** Commit: `Added Sentry client and poller`.

### Task 7: SSRF guard and endpoint checker

**Files:** Create `src/uptime/ssrf-guard.ts`, `src/uptime/checker.ts`; tests `test/uptime/ssrf-guard.test.ts`, `test/uptime/checker.test.ts`.

**Interfaces:** Produces
```ts
export function isBlockedAddress(ip: string): boolean; // loopback, private, link-local, unspecified, CGNAT, multicast, IPv6 equivalents, IPv4-mapped IPv6
export function validateEndpointUrl(raw: string, allowedHosts: string[]): { ok: true; url: URL } | { ok: false; error: string }; // http/https only, no userinfo, literal blocked IPs rejected unless host allowed
export type FailureKind = 'status' | 'timeout' | 'dns' | 'refused' | 'reset' | 'tls' | 'blocked' | 'other';
export type CheckResult = { ok: true; status: number } | { ok: false; kind: FailureKind; detail: string };
export interface CheckOptions { url: string; timeoutMs: number; maxBodyBytes: number; allowedHosts: string[]; lookup?: typeof import('node:dns').lookup }
export function checkEndpoint(opts: CheckOptions): Promise<CheckResult>;
export function describeFailure(r: Extract<CheckResult, { ok: false }>): string; // e.g. "HTTP 503", "timeout"
```
Pitfall: Node skips the `lookup` option for IP-literal hosts, so literals must be checked before connecting. Use `node:http`/`node:https` with a custom `lookup` that rejects blocked results, `GET`, no redirect following, abort after `timeoutMs`, destroy the response after `maxBodyBytes`.

- [ ] **Step 1:** Guard tests: `blocks 127.0.0.1, 10.0.0.1, 172.16.0.1, 192.168.1.1, 169.254.169.254, 0.0.0.0, ::1, fe80::1, fc00::1, ::ffff:127.0.0.1`; `allows 93.184.216.34 and 2606:4700::1111`; `validateEndpointUrl rejects ftp:, file:, javascript:`; `rejects http://user:pass@example.com`; `rejects http://2130706433 and http://[::ffff:127.0.0.1]` (URL parser normalises them); `accepts a host listed in allowedHosts`.
- [ ] **Step 2:** Checker tests against a local `node:http` server, using `allowedHosts: ['127.0.0.1']` unless noted: `200 is up`, `302 is up and is not followed`, `404 and 503 are down kind status`, `slow server is down kind timeout`, `closed port is down kind refused`, `large body stops at maxBodyBytes`, `loopback without allowedHosts is blocked`, `hostname resolving to 10.0.0.5 via injected lookup is blocked`, `a lookup that returns a public address first time and a private one second time is blocked on the second check` (rebinding).
- [ ] **Step 3:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 4:** Commit: `Added SSRF guard and endpoint checker`.

### Task 8: Uptime state and scheduler

**Files:** Create `src/uptime/state.ts`, `src/uptime/scheduler.ts`; tests `test/uptime/state.test.ts`, `test/uptime/scheduler.test.ts`.

**Interfaces:** Consumes `CheckResult`, `EndpointState`, db functions, `Notifier`, `checkEndpoint`, `UptimeSettings`. Produces
```ts
export type Transition = 'went-down' | 'recovered' | null;
export function applyCheck(state: EndpointState, result: CheckResult, nowMs: number, failureThreshold: number): { state: EndpointState; transition: Transition };
export function startUptimeScheduler(deps: { db: Db; settings: UptimeSettings; notifier: Notifier; log: Logger; check?: typeof checkEndpoint; now?: () => number; tickMs?: number; concurrency?: number }): () => void; // returns stop; default tick 5 s, concurrency 5
```
Rules: success resets failures; status becomes `down` at `failureThreshold` consecutive failures; `downSince` set then. Scheduler sends `uptime-down` whenever status is `down` and `downNotified` is false (so a failed send retries on the next check), then sets `downNotified` only after a successful send. Sends `uptime-up` only if `recoveryMessages` and the outage had been notified. Pause/resume come from the database; paused endpoints are never checked.

- [ ] **Step 1:** State tests: `two failures stay up, third goes down with transition went-down`, `a success between failures resets the count`, `success after down gives recovered and clears downSince`, `down stays down without a second transition`, `paused state is unchanged by applyCheck`.
- [ ] **Step 2:** Scheduler tests (fake `check`, `now`, recording notifier): `posts exactly one down message across five failing checks`, `failed send is retried on the next check and not marked notified`, `recovery message sent with the outage duration`, `no recovery message when recoveryMessages is false`, `no recovery message when the down message never got delivered`, `restart mid-outage (new scheduler, same db) does not re-announce`, `paused endpoints are not checked`, `a throwing check is treated as failure kind other and does not stop the loop`, `respects each endpoint's own interval`.
- [ ] **Step 3:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 4:** Commit: `Added uptime state machine and scheduler`.

### Task 9: Discord permissions, notifier, and client

**Files:** Create `src/discord/permissions.ts`, `src/discord/client.ts`; tests `test/discord/permissions.test.ts`, `test/discord/client.test.ts`.

**Interfaces:** Consumes `Notification`, `Notifier`, `renderNotification`. Produces
```ts
export function isAuthorized(input: { guildId: string | null; roleIds: string[] }, cfg: { guildId: string; allowedRoleIds: string[] }): boolean;
export function createDiscordNotifier(fetchChannel: (id: string) => Promise<{ send(payload: unknown): Promise<unknown> } | null>): Notifier; // rejects when the channel is missing or send fails
export function connectDiscord(config: Config, onInteraction: (i: unknown) => Promise<void>, log: Logger): Promise<{ notifier: Notifier; registerCommands(defs: unknown[]): Promise<void>; stop(): Promise<void> }>;
```
Discord's REST layer already queues and retries on HTTP 429 using `Retry-After`; confirm that against the installed discord.js version and note it in a comment rather than re-implementing it. Intents: `Guilds` only. Commands are registered as guild commands for `config.guildId`.

- [ ] **Step 1:** Tests: `authorized when guild matches and one role matches`, `denied in another guild`, `denied in DM (guildId null)`, `denied with no matching role`; notifier: `sends the rendered payload to the channel`, `rejects when the channel cannot be fetched`, `rejects when send throws`.
- [ ] **Step 2:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 3:** `connectDiscord` has no unit test (needs Discord); it is exercised in Task 12's manual check.
- [ ] **Step 4:** Commit: `Added Discord client and permissions`.

### Task 10: Uptime slash commands

**Files:** Create `src/discord/commands/uptime.ts`, `src/discord/interactions.ts`; tests `test/discord/commands/uptime.test.ts`, `test/discord/interactions.test.ts`.

**Interfaces:** Consumes db functions, `validateEndpointUrl`, `UptimeSettings`, `isAuthorized`. Produces
```ts
export interface UptimeCommandInput { subcommand: 'add' | 'remove' | 'list' | 'pause' | 'resume' | 'status'; channelId: string; options: { url?: string; name?: string; interval?: number; timeout?: number; channel?: string } }
export interface UptimeCommandDeps { db: Db; settings: UptimeSettings; channelExists(id: string): Promise<boolean>; now(): number }
export function handleUptimeCommand(input: UptimeCommandInput, deps: UptimeCommandDeps): Promise<string>; // reply text; all user text escaped
export const uptimeCommandDefinition: unknown; // SlashCommandBuilder JSON, setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild); add's help says "2xx and 3xx count as up; redirects are not followed"
export function routeInteraction(i: MinimalInteraction, deps: { config: Config; command: UptimeCommandDeps }): Promise<void>; // checks isAuthorized first; unauthorized gets an ephemeral refusal, other guild gets nothing
```
`MinimalInteraction` is a small interface (guildId, member role ids, channelId, command name, subcommand, options getters, `reply({content, ephemeral})`) that the real discord.js interaction satisfies, so tests use a fake.

- [ ] **Step 1:** Command tests: `add stores the endpoint with defaults and replies with name and interval`, `add uses the invoking channel unless channel is given`, `add rejects interval below 30`, `add rejects timeout above the interval`, `add rejects a blocked URL with the guard's message`, `add rejects duplicate names`, `add rejects when maxEndpoints is reached`, `add rejects a channel the bot cannot see`, `remove, pause, resume on unknown name reply not found`, `list and status show state, last check, and escape a name like @everyone`.
- [ ] **Step 2:** Router tests: `authorized user gets the handler's reply ephemerally`, `user without role is refused and the handler is not called`, `interaction from another guild is ignored without reply`, `a handler that throws replies with a generic error and logs`.
- [ ] **Step 3:** Run, expect FAIL. Implement. Run, expect PASS.
- [ ] **Step 4:** Commit: `Added uptime slash commands`.

### Task 11: Entry point

**Files:** Modify `src/index.ts`; test `test/index.test.ts` for the wiring helper only.

**Interfaces:** Consumes everything above. Produces `export async function main(env: NodeJS.ProcessEnv): Promise<void>`; `src/index.ts` calls it when run directly.

Startup order: `loadConfig` (fail fast, exit 1 with a clear message) → `createLogger(collectSecrets(config))` → `openDatabase(dataDir/monitor.db)` → `syncMonitors` → `connectDiscord` → `registerCommands([uptimeCommandDefinition])` → `startHeartbeat(dataDir/heartbeat, 60_000)` → `startSentryPolling` → `startUptimeScheduler`. On `SIGTERM`/`SIGINT`: stop pollers, scheduler, heartbeat, Discord, close db, exit 0. Unhandled rejections are logged and do not crash the process.

- [ ] **Step 1:** Test `main exits with a clear error and no secret in output when config is invalid` using an injected exit/log.
- [ ] **Step 2:** Implement, run `npm test` and `npm run typecheck`. Expected: all pass.
- [ ] **Step 3:** Commit: `Wired up entry point`.

### Task 12: Docker image and Compose

**Files:** Create `Dockerfile`, `docker-compose.yml`; modify `.dockerignore`.

**Interfaces:** Produces image with `/app` (code), `/data` (owned by `node`, volume), `/config/config.yaml` (mounted).

- [ ] **Step 1:** `Dockerfile`: `node:<pinned-LTS>-alpine` pinned by exact version tag; `npm ci --omit=dev`; copy `src/` and `package*.json` only; `RUN mkdir /data && chown node:node /data` so a new named volume inherits the owner; `USER node`; OCI labels (source, license, version arg); `HEALTHCHECK` runs `node src/healthcheck.ts`; `CMD ["node","src/index.ts"]`.
- [ ] **Step 2:** `docker-compose.yml`: one service, `restart: unless-stopped`, `env_file: .env`, `read_only: true`, `tmpfs: [/tmp]`, volumes `monitor-data:/data` and `./config.yaml:/config/config.yaml:ro`, `environment` sets `CONFIG_PATH` and `DATA_DIR`, logging `json-file` with `max-size: 10m`, `max-file: "3"`, `security_opt: [no-new-privileges:true]`, `cap_drop: [ALL]`, no `ports`, no `deploy.replicas`.
- [ ] **Step 3:** Verify build: `docker build -t discord-monitor:test .` succeeds; `docker run --rm discord-monitor:test id -u` prints a non-zero id.
- [ ] **Step 4:** Verify no secrets in the image: `docker run --rm --entrypoint sh discord-monitor:test -c "find / -name '.env*' -o -name 'config.yaml' 2>/dev/null"` prints nothing under `/app` or `/config`.
- [ ] **Step 5:** Verify private blocking from inside the container: run `node -e` importing `src/uptime/checker.ts` against `http://172.17.0.1` and the Docker host gateway address (`docker network inspect bridge` for it). Expected: `kind: 'blocked'` for both.
- [ ] **Step 6:** Verify bad config exits cleanly with a readable error and no restart storm on a throwaway tag. Then write down for the user that a real-Discord check needs their bot token: they run `docker compose up -d` with their own `.env` and `config.yaml`, create a test endpoint, and confirm the commands appear. Do not ask for the token in chat.
- [ ] **Step 7:** Commit: `Added Dockerfile and compose file`.

### Task 13: CI and Docker Hub release workflows

**Files:** Create `.github/workflows/ci.yml`, `.github/workflows/release.yml`.

**Interfaces:** Consumes GitHub repo variables `DOCKERHUB_USERNAME`, `IMAGE_NAME` and secret `DOCKERHUB_TOKEN`, all created by the user.

- [ ] **Step 1:** `ci.yml` on pull request and push to the default branch: checkout, setup-node (pinned version), `npm ci`, `npm run typecheck`, `npm test`, then `docker build` with no push.
- [ ] **Step 2:** `release.yml` on tags matching `v*`: set up QEMU and Buildx, log in with the secret, build `linux/amd64,linux/arm64`, push tags `<version>` and `latest`. Before pushing, build the image to the local daemon and fail if it contains `.env`, `config.yaml`, or a string matching `SENTRY_TOKEN_[A-Z0-9_]+=\S` or a Discord token shape. Pin each action to a major version. Read the secret only through `secrets.*`.
- [ ] **Step 3:** Validate the YAML syntax locally (`actionlint` if available, otherwise a YAML parse). Do not trigger either workflow.
- [ ] **Step 4:** Commit: `Added CI and release workflows`.

### Task 14: README and AGENTS.md

**Files:** Create `README.md`; modify `AGENTS.md` (Stack, Commands).

- [ ] **Step 1:** `README.md` covers: what it does; Discord setup (create application and bot, invite with `bot` and `applications.commands`, permissions Send Messages and Embed Links, channel access); Sentry token (read-only internal integration, scopes found in Task 6 Step 1, organization auth tokens likely cannot read issues); `config.yaml` and `.env` setup from the examples; run with Compose; update steps (`docker compose pull`, `docker compose up -d`, then confirm the volume kept its data with `docker volume inspect` and by checking that `/uptime list` still shows the endpoints); DNS and clock notes; the suggestion of an outside heartbeat service; how to check Docker is installed on the server before deploying.
- [ ] **Step 2:** Update `AGENTS.md` Stack (Node version, driver, test runner) and Commands (`npm test`, `npm run typecheck`, `npm start`, `docker compose up -d`). Remove "Status: Planning".
- [ ] **Step 3:** Search the repo for real project names and real-looking ids. Expected: none in `src/`, `test/`, examples, or workflows.
- [ ] **Step 4:** Commit: `Added README and updated agent guide`.

---

## Self-review

- **Spec coverage:** Sentry monitors (T6), baseline (T6), summary and 429 (T5, T6, T9 note), credentials (T3), uptime rules and defaults (T7, T8, T10), SSRF (T7, T12 step 5), access control (T9, T10), untrusted text (T5), container requirements (T12), public image and release (T13), docs and update steps (T14), heartbeat/healthcheck (T2, T12). The suggested outside heartbeat is documented only, as the spec says.
- **Type consistency:** `Notification`, `Notifier`, `Db`, `EndpointRow`, `EndpointState`, `CheckResult`, `UptimeSettings`, `Config` are each defined once and used by those names. Guild-scoping was dropped from tables because the design is single-server, so the per-guild endpoint limit is `maxEndpoints`.
- **Open for the builder:** Sentry response field mapping and regression key (T6 step 1), exact embed layout, scheduler jitter.
