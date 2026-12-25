# Certificate Expiry Warning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Post one Discord warning when an HTTPS endpoint's certificate has 14 days or less left.

**Architecture:** The uptime checker reads the certificate's expiry date from the connection it already opens and returns it with the check result. The scheduler stores the date, decides whether a warning is due, and sends it through the existing `Notifier`. Up/down logic in `state.ts` is not touched.

**Tech Stack:** Node.js 26 with type stripping, `node:https`, `node:sqlite`, `node:test`, discord.js. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-25-certificate-expiry-design.md`

## Global Constraints

- Setting: `uptime.certWarningDays`, integer, default 14. 0 turns the warning off.
- One warning per certificate expiry date, remembered in the database.
- The certificate is untrusted: use only its expiry date, and ignore it if it is not a valid date.
- Address checks, response limits, and no-redirect behavior do not change.
- `.ts` import extensions, `import type`, no enums or parameter properties.
- No real endpoint, organization, or id in code or tests.
- Commits: one line, past tense, no body, no attribution. **Commit only if the user has said to**; otherwise skip the commit steps.

## Review Focus

1. Several servers behind one name with different certificates: alternating dates must not repeat the warning. (Task 3)
2. Second and later checks of the same host: Node resumes the TLS session and returns no certificate, so the date would go stale. (Task 1)
3. The site is failing (503 or no response) while its certificate is close to expiry: both alerts are posted. (Tasks 1 and 3)
4. A certificate with an unreadable date: the check result is unaffected and nothing is posted. (Task 1)
5. The stored date has passed: status says "expired", not a negative number of days. (Task 4)

---

### Task 1: Read the expiry date in the checker

**Files:**
- Create: `test/support/self-signed-cert.ts`
- Modify: `src/uptime/checker.ts`
- Test: `test/uptime/checker.test.ts`

**Interfaces:**
- Produces: both variants of `CheckResult` gain `certExpiresAt?: number` (epoch ms). `CheckOptions` gains `ca?: string`, used only by tests. `parseCertExpiry(validTo: unknown): number | undefined`. Test helper `selfSignedCert(notAfter: Date): { key: string; cert: string }`.

- [ ] **Step 1: Add the test helper.** It builds the certificate in memory, so no private key is committed and no fixture expires. This code was tried against Node 26.3.1.

```ts
import { generateKeyPairSync, sign } from 'node:crypto';

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body: Buffer = Buffer.concat(parts);
  const n: number = body.length;
  const length: number[] = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}
const seq = (...parts: Buffer[]): Buffer => der(0x30, ...parts);
const oid = (hex: string): Buffer => der(0x06, Buffer.from(hex, 'hex'));
const time = (d: Date): Buffer => der(0x18, Buffer.from(d.toISOString().replace(/[-:T]|\.\d+/g, '')));

// A throwaway self-signed certificate for "localhost", so no private key is committed.
export function selfSignedCert(notAfter: Date): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const algorithm: Buffer = seq(oid('2a8648ce3d040302')); // ecdsa-with-SHA256
  const name: Buffer = seq(der(0x31, seq(oid('550403'), der(0x0c, Buffer.from('localhost'))))); // CN
  const altName: Buffer = seq(oid('551d11'), der(0x04, seq(der(0x82, Buffer.from('localhost'))))); // SAN
  const tbs: Buffer = seq(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, Buffer.from([1])), // serial
    algorithm, name,
    seq(time(new Date(notAfter.getTime() - 90 * 86_400_000)), time(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(altName)),
  );
  const cert: Buffer = seq(tbs, algorithm, der(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
  };
}
```

- [ ] **Step 2: Write the failing tests.** Add `startTlsServer(notAfter, handler)` next to `startServer`: the same shape plus `ca`, using `https.createServer` on `127.0.0.1` and the URL `https://localhost:PORT/`. Call `checkEndpoint` with `allowedHosts: ['localhost']`, that `ca`, and a `lookup` that returns `127.0.0.1`. `END` is 10 days ahead, rounded down to a whole second, as epoch ms.

| Test | Assertion |
|---|---|
| `an https check returns the certificate expiry on every check` | two checks in a row both deep-equal `{ ok: true, status: 200, certExpiresAt: END }` |
| `a 503 over https still returns the expiry` | `r.ok === false`, `r.kind === 'status'`, `r.certExpiresAt === END` |
| `an https server that never answers still returns the expiry` | `timeoutMs: 300`; `r.kind === 'timeout'`, `r.certExpiresAt === END` |
| `an expired certificate is a TLS failure with no expiry` | certificate ended yesterday; `r.kind === 'tls'`, `'certExpiresAt' in r === false` |
| `parseCertExpiry accepts only a valid date` | `'Mar  8 16:04:51 2027 GMT'` gives `Date.UTC(2027, 2, 8, 16, 4, 51)`; `undefined`, `''`, `'nonsense'`, and `42` give `undefined` |

- [ ] **Step 3: Run** `node --test test/uptime/checker.test.ts`. Expected: the new tests fail.

- [ ] **Step 4: Implement.** In `checkEndpoint`:
  - Pass `agent: false` in the request options. A fresh agent has no TLS session cache, so every check gets the certificate. Without it, the first test fails on its second check. Add a comment saying so.
  - Pass `ca` only when it is set.
  - On the request's `socket` event, listen once for `secureConnect` and store `parseCertExpiry(socket.getPeerCertificate().valid_to)`. Do this for `https:` URLs only.
  - In `finish`, add `certExpiresAt` to the result only when it is defined. Existing tests deep-equal results without the key.

- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: all pass.

- [ ] **Step 6: Commit** `Added certificate expiry date to uptime check results`

### Task 2: Store the dates

**Files:**
- Modify: `src/db/migrations.ts`, `src/db/uptime-repo.ts`
- Test: `test/db/db.test.ts`

**Interfaces:**
- Produces: `interface CertState { expiresAt: number | null; warnedFor: number | null }` and `saveCertState(db: Db, endpointId: number, c: CertState): void`, both in `uptime-repo.ts`. `listEndpoints` and `dueEndpoints` return `Array<{ endpoint: EndpointRow; state: EndpointState; cert: CertState }>`.

`EndpointState` and `saveState` stay as they are, so a normal up/down save cannot erase the dates.

- [ ] **Step 1: Write the failing tests.**

| Test | Assertion |
|---|---|
| `certificate dates start empty and round-trip` | a new endpoint has `cert` `{ expiresAt: null, warnedFor: null }`; after `saveCertState` with `{ expiresAt: 5, warnedFor: 4 }`, both `listEndpoints` and `dueEndpoints` return it |
| `saveState, pause and resume keep the certificate dates` | dates are unchanged after each |
| `a version 1 database gains the certificate columns and keeps its endpoints` | see below |

For the version 1 test, open a file database, add an endpoint, and save a `down` state. Drop both new columns with `ALTER TABLE uptime_state DROP COLUMN`, run `PRAGMA user_version = 1`, close, and reopen. Assert that the endpoint and its `down` state are still there and that `cert` is empty.

- [ ] **Step 2: Run** `node --test test/db/db.test.ts`. Expected: the new tests fail.

- [ ] **Step 3: Implement.** Append a second entry to `MIGRATIONS`; do not edit the first. It adds `cert_expires_at INTEGER` and `cert_warned_for INTEGER` to `uptime_state`, both nullable. Extend `JOINED_SELECT` and `JoinedRow`, and add a `toCert` mapper.

- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: all pass.

- [ ] **Step 5: Commit** `Added storage for certificate expiry dates`

### Task 3: Send the warning

**Files:**
- Create: `src/uptime/certificate.ts`
- Modify: `src/config/types.ts`, `src/config/load.ts`, `config.example.yaml`, `src/notifier.ts`, `src/discord/format.ts`, `src/uptime/scheduler.ts`
- Test: create `test/uptime/certificate.test.ts`; modify `test/uptime/scheduler.test.ts`, `test/config/load.test.ts`, `test/discord/format.test.ts`, `test/discord/commands/uptime.test.ts` (settings literal only)

**Interfaces:**
- Consumes: `CheckResult.certExpiresAt`, `CertState`, `saveCertState`.
- Produces: `UptimeSettings.certWarningDays: number`. `certWarningDue(cert: CertState, nowMs: number, warningDays: number): boolean` and `DAY_MS = 86_400_000` in `certificate.ts`. Notification `{ kind: 'certificate-expiring'; channelId: string; name: string; url: string; expiresAt: Date }`.

- [ ] **Step 1: Write the failing unit tests.**
  - `certWarningDue` with 14 days: exactly 14 days left is `true`; 14 days plus 1 ms is `false`; no expiry date is `false`; `warnedFor` equal to `expiresAt` is `false`; `expiresAt` later than `warnedFor` is `true`; `expiresAt` earlier than `warnedFor` is `false`; `warningDays` 0 is `false`.
  - Config: default is 14, 0 is accepted, and -1 is rejected with a message matching `/certWarningDays/`.
  - Embed: contains the name, the URL as code, and `<t:SECONDS:F>`; `color` is `0xe67e22`; a name of `@everyone` does not survive.

- [ ] **Step 2: Write the failing scheduler tests.** Add `certWarningDays: 14` to `SETTINGS`. Script results with `certExpiresAt`.

| Test | Assertion |
|---|---|
| `warns once when the certificate is close to expiry` | three checks at 10 days left send one `certificate-expiring` with that `expiresAt` |
| `does not warn when the certificate has more than 14 days left` | nothing sent; the date is stored |
| `a restart does not repeat the certificate warning` | a second rig on the same database sends nothing |
| `a failed certificate warning is retried on the next check` | `warnedFor` stays `null` after the failure; the next check sends it |
| `a renewed certificate is warned about again when it gets close` | warn, then 90 days left (nothing), then move the clock to 10 days left (second warning) |
| `servers with different certificates do not repeat the warning` | dates A, B, A, B, with B later than A and both within 14 days, send exactly two warnings |
| `a check without a certificate keeps the last date and sends nothing` | the stored date is unchanged after a `dns` failure |
| `a failing site with a certificate close to expiry gets both alerts` | three 503 results with `certExpiresAt` send one `uptime-down` and one `certificate-expiring` |

- [ ] **Step 3: Run** `npm test`. Expected: the new tests fail.

- [ ] **Step 4: Implement.**
  - `certWarningDue` compares `expiresAt > warnedFor`, not `!==`. That is what stops the repeat when several servers hold different certificates.
  - In `checkOne`, after the existing `saveState` call: if `result.certExpiresAt` is defined, build the new `CertState`, send the warning if due, set `warnedFor` only after the send succeeds, then call `saveCertState`. A failed send logs `could not send certificate warning, will retry`.
  - Pass `cert` from `dueEndpoints` through to `checkOne`.
  - Embed: title `NAME: certificate expires soon`, `ORANGE`, fields `URL`, `Expires` (`stamp` style `F`), and `Time left` (`stamp` style `R`).
  - `config.example.yaml`: `certWarningDays: 14`, with the comment `warn this many days before a certificate expires, 0 = off`.

- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: all pass.

- [ ] **Step 6: Commit** `Added certificate expiry warning`

### Task 4: Show it in status and document it

**Files:**
- Modify: `src/discord/commands/uptime.ts`, `README.md`
- Test: `test/discord/commands/uptime.test.ts`

**Interfaces:**
- Consumes: `cert` from `listEndpoints`, `DAY_MS`, `deps.now()`.

- [ ] **Step 1: Write the failing test** `status shows the days left on the certificate`. `now()` is `1_000_000`. After `saveCertState`, the status reply contains:
  - 12.5 days left: `cert: 12 days left`
  - 1.5 days left: `cert: 1 day left`
  - 1 hour left: `cert: under 1 day left`
  - in the past: `cert: expired`
  - no date: no `cert:` at all

- [ ] **Step 2: Run** `node --test test/discord/commands/uptime.test.ts`. Expected: the new test fails.

- [ ] **Step 3: Implement** `certText(expiresAt: number | null, nowMs: number): string` in the command file and append it to each status line after the last check time, as `, cert: …`. Round days down.

- [ ] **Step 4: Update `README.md`.** Mention the days left in the `/uptime status` row. After the paragraph on up and down, add one that covers the 14-day warning, the setting and 0 to turn it off, one message per certificate, that redirect targets are not checked, and that certificates living less than 14 days trigger a warning after every renewal.

- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: all pass.

- [ ] **Step 6: Commit** `Added certificate days left to uptime status`
