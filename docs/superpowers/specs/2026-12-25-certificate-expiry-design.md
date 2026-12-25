# Certificate expiry warning: design

Status: approved 2026-12-25. Extends `2026-12-21-discord-monitor-design.md`.

## Intent

An expired certificate is only reported today as a "TLS error" down alert, after the site is already broken. Warn 14 days ahead instead.

## Behavior

- When an HTTPS endpoint's certificate has `certWarningDays` or less left, post one orange message to the endpoint's alert channel: name, URL, expiry date.
- Post once per certificate expiry date. Remember the date warned about in the database, so a restart does not repeat it. A renewed certificate has a new date and resets this.
- If the Discord send fails, log it, leave the date unrecorded, and retry on the next check.
- The certificate is read whenever the TLS handshake succeeds, whatever the HTTP status is.
- If a check yields no certificate (plain HTTP, or a failed connection), keep the last known date and send no warning.
- An expired certificate stays a "TLS error" down alert, as today.
- `/uptime status` also shows the days left for endpoints with a known date.
- Paused endpoints are not checked, so they get no warning.

## Setting

`uptime.certWarningDays`: integer, default 14. 0 turns the warning off.

## Storage

One new migration adds two nullable columns to `uptime_state`: the last seen expiry date and the expiry date last warned about. Existing endpoints and their state are kept.

## Approaches

1. **Read the certificate during the normal uptime check (picked).** No extra connection, and the existing connect-time address check covers it.
2. **Separate daily certificate job.** Fewer reads, but adds a second scheduler and a second connection path that needs the same address protection. Rejected.

## Constraints

- The certificate is untrusted input. Use only its expiry date, parse it defensively, and ignore it if it is not a valid date.
- Address checks, response limits, and no-redirect behavior do not change.

## Non-goals and limits

- No repeated or second reminder.
- Redirect targets are not checked, only the host in the endpoint's URL.
- Certificates that live for less than 14 days trigger a warning after every renewal. A per-endpoint override would fix this. Not built.

## Left to the builder

Column names, embed wording, and how the expiry date travels from the checker to the scheduler.
