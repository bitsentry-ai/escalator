# Diagnostics

Administrators open **Diagnostics** in the web app to see how far setup has got, how Escalator is used and what needs attention. The tRPC query is `diagnostics.report` and needs the `audit:read` capability.

## The report

Every value is a count, a yes or no, a time or a fixed label. The report never holds names, addresses, messages, payloads, URLs or IDs.

- `setup`: ten yes or no milestones, in the order an operator completes them, from the first service to the first acknowledged page.
- `configuration`: enabled services, environments, people by role, contacts by channel, schedules, enabled policies, signal sources by type, probes, heartbeats, metric monitors, deployment targets and whether investigation is configured.
- `activity`: the last 30 days of incidents, pages by state, delivery attempts by channel and outcome, escalation steps, time to acknowledge in buckets, steps that reached someone per page, and how recent the last incident and acknowledgement were.
- `attention`: the last 7 days of failed deliveries by channel and reason, uncovered steps, exhausted pages and background work that ended failed.
- `readiness`: the same readiness result and reasons as the health check.
- `faults`: counts by fault kind and failed work by kind since the server started at `since`. These counts live in memory and reset on restart.

A section is `null` when its read failed or timed out; the screen says it could not be loaded. The report also carries `release`, the schema and contract versions and `generatedAt`.

Nothing leaves the host. **Copy report** puts the JSON on the clipboard, and sharing it is the operator's choice.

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

`work` is a fixed work kind; watchdog jobs show as `health.watchdog` and unlisted kinds as `other`. `error`, when present, holds only the error `name`, `code`, up to three `causes` and up to eight code `frames` inside the app or `node_modules`. Messages are never logged. A repeated fault for the same subject logs at most once a minute; the next line carries `suppressed`, the number of lines skipped.

Node still prints the raw uncaught error to stderr when the process crashes. Only the fault line is scrubbed, so treat crash output as sensitive.

## Release

Build the image with `--build-arg ESCALATOR_RELEASE=$(git rev-parse --short HEAD)`. A 7 to 40 character lowercase commit hash or a semver such as `1.2.3` is accepted; anything else shows as `unknown`.
