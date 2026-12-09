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

The "Needs attention" total counts failed deliveries, uncovered steps, exhausted pages and failed work from `attention`, readiness reasons, and `loop.failed` and `request.failed`. Attempts that failed are not counted, since a later attempt may succeed. Failed work is counted per kind as the larger of the stored 7-day count and the in-memory count, so the same failure is never counted twice and a repeating job that used its retries and was re-armed still counts.

A section is `null` when its read failed or timed out; the screen says it could not be loaded. The report also carries `release`, the schema and contract versions and `generatedAt`.

Nothing leaves the host. **Copy report** puts the JSON on the clipboard, and sharing it is the operator's choice. When the browser cannot copy, for example on a plain HTTP install, the screen shows the JSON in a read-only text box to select and copy by hand.

## Fault log lines

The server writes one JSON line per fault to the console with context `EscalatorFault`:

```json
{"level":"error","pid":7,"timestamp":1765270000000,"message":{"fault":"job.failed","work":"paging.send","queue":"outbox","rearmed":false,"release":"1a2b3c4"},"context":"EscalatorFault"}
```

`message.fault` is one of:

- `job.attempt_failed` (`warn`): one attempt threw or timed out (`cause`). The work may still retry.
- `job.failed` (`error`): the work gave up, or a repeating job used its budget and was re-armed (`rearmed: true`). **Alert on this line.**
- `loop.failed` (`error`): a background polling loop (`loop`) hit an error.
- `request.failed` (`error`): a tRPC procedure (`procedure`) failed with an internal error.
- `process.crashed` (`error`): an uncaught exception is about to stop the process.

`investigation.run` and `rules.propose` are failed by their own runtimes, not by the job runner, so they never write a `job.failed` line. They only appear in the 7-day failed work in `attention`.

`work` is a fixed work kind; watchdog jobs show as `health.watchdog` and unlisted kinds as `other`. `error`, when present, holds only the error `name`, `code`, up to three `causes` and up to eight code `frames` inside the app or `node_modules`. Messages are never logged. A repeated fault logs at most one line per minute for each kind and subject; the next line carries `suppressed`, the number of lines skipped. Alert on the line being present, and read totals on the Diagnostics screen.

Node still prints the raw uncaught error to stderr when the process crashes. Only the fault line is scrubbed, so treat crash output as sensitive.

## Release

Build the image with `--build-arg ESCALATOR_RELEASE=$(git rev-parse --short HEAD)`. A 7 to 40 character lowercase commit hash or a semver such as `1.2.3` is accepted; anything else shows as `unknown`.
