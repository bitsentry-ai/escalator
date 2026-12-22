# Diagnostics

Administrators open **Diagnostics** in the web app to see how far setup has got, how Escalator is used and what needs attention. The tRPC query is `diagnostics.report` and needs the `audit:read` capability.

## The report

Every value is a count, a yes or no, a time or a fixed label. The report never holds names, addresses, messages, payloads, URLs or IDs.

- `setup`: ten yes or no milestones, in the order an operator completes them, from the first service to the first acknowledged page.
- `configuration`: enabled services, environments, people by role, contacts by channel, schedules, enabled policies, signal sources by type, probes, heartbeats, metric monitors, deployment targets and whether investigation is configured.
- `activity`: the last 30 days of incidents, pages by state, delivery attempts by channel and outcome, escalation steps, time to acknowledge in buckets, steps that reached someone per page, and how recent the last incident and acknowledgement were.
- `attention`: the last 7 days of failed deliveries by channel and reason, uncovered steps, exhausted pages and background work that ended failed.
- `readiness`: the same readiness result and reasons as the health check.
- `faults`: counts of `job.attempt_failed`, `job.failed`, `loop.failed` and `request.failed`, and failed work by kind, since the server started at `since`. These counts live in memory and reset on restart. A crash stops the process, so `process.crashed` is logged but never counted.

The "Needs attention" total counts failed deliveries, uncovered steps, exhausted pages and failed work from `attention`, readiness reasons, and `loop.failed` and `request.failed`. Attempts that failed are not counted, since a later attempt may succeed. Failed work is counted per kind as the larger of the stored 7-day count and the in-memory count, so the same failure is never counted twice and a repeating job or an escalation step that used its retries and was re-armed still counts.

A section is `null` when its read failed or timed out; the screen says it could not be loaded. The report also carries `release`, the schema and contract versions and `generatedAt`.

**Copy report** puts the JSON on the clipboard. When the browser cannot copy, for example on a plain HTTP install, the screen shows the JSON in a read-only text box to select and copy by hand.

## Sharing

Sharing is on by default. A build with an empty destination token never shares, and the screen says nothing is sent. The query `diagnostics.sharing` (also `audit:read`) tells the screen whether sharing is on and shows the install ID.

- **What**: this report, flattened, plus up to 20 distinct scrubbed faults seen by the sending process since its last send. A fault carries its kind, its fixed subject fields, a count, and the error name, code, cause names and up to four code locations (`path:line:column function`), a subset of the `EscalatorFault` log lines. Error names, codes and code locations come from the code that failed, so they are not fixed labels. Messages are never sent. The workspace ID, host names, URLs, names, contact details and incident text are never sent. When the request would pass 14,000 bytes, faults are left out and counted in `faults_dropped`.
- **When**: the first send is 24 hours after sharing is first on, then once a day. The server checks about once an hour. A failed send is not retried until the next day and writes one warning line. So does a day when the report cannot be built. If the sharing state cannot be read or written, for example because `deploy/runtime-grants.sql` was not re-run after an upgrade, the server warns once and sends nothing.
- **Where**: PostHog Cloud at `https://us.i.posthog.com`, in BitSentry's product analytics project. Every event carries `product: escalator`. Like any HTTPS request, the receiving service sees the server's public IP address; it is not part of the report. The request needs outbound HTTPS; when it is blocked, the send is skipped.
- **Who**: a random install ID, created by the database migration and kept in the database. It is not derived from the workspace ID.
- **Which process**: when several server processes share one database, one of them sends each day, and the faults are only those that process saw.

To turn sharing off, set `ESCALATOR_TELEMETRY=off` or `DO_NOT_TRACK=1` in `app.env`, then restart. Any `ESCALATOR_TELEMETRY` value other than `on` turns it off, and any `DO_NOT_TRACK` value other than empty or `0` turns it off. Setting either on the host shell does nothing, because the container only reads `app.env`. On start with sharing on, the server logs one line saying so.

To ask BitSentry to delete what a server sent, send its install ID, shown on the Diagnostics screen, to admin@bitsentry.ai.

## Fault log lines

The server writes one JSON line per fault to the console with context `EscalatorFault`:

```json
{"level":"error","pid":7,"timestamp":1765270000000,"message":{"fault":"job.failed","work":"paging.send","queue":"outbox","rearmed":false,"release":"1a2b3c4"},"context":"EscalatorFault"}
```

`message.fault` is one of:

- `job.attempt_failed` (`warn`): one attempt threw or timed out (`cause`). The work may still retry.
- `job.failed` (`error`): the work gave up, or a repeating job or an escalation step used its budget and was re-armed (`rearmed: true`). **Alert on this line.**
- `loop.failed` (`error`): a background polling loop (`loop`) hit an error.
- `request.failed` (`error`): a tRPC procedure (`procedure`) failed with an internal error.
- `process.crashed` (`error`): an uncaught exception is about to stop the process.

`investigation.run` and `rules.propose` are failed by their own runtimes, not by the job runner, so they never write a `job.failed` line. They only appear in the 7-day failed work in `attention`.

`work` is a fixed work kind; watchdog jobs show as `health.watchdog` and unlisted kinds as `other`. `error`, when present, holds only the error `name`, `code`, up to three `causes` and up to eight code `frames` inside the app or `node_modules`. Messages are never logged. A repeated fault logs at most one line per minute for each kind and subject; the next line carries `suppressed`, the number of lines skipped. Alert on the line being present, and read totals on the Diagnostics screen.

Node still prints the raw uncaught error to stderr when the process crashes. Only the fault line is scrubbed, so treat crash output as sensitive.

## Release

Build the image with `--build-arg ESCALATOR_RELEASE=$(git rev-parse --short HEAD)`. A 7 to 40 character lowercase commit hash or a semver such as `1.2.3` is accepted; anything else shows as `unknown`.
