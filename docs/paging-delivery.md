# Durable page delivery

`PageDelivery` consumes the persisted `paging.send` outbox intent. It locks the
page before the work row, verifies the live claim and reads approved secret IDs
from the stored payload. An acknowledged or resolved page cannot start another send.
A page that is still unsent when a later step starts is sent late. The provider receives the claim-bound secret-use context;
credentials are resolved by the host secret adapter only during the request.

Before network I/O, one transaction commits an in-flight attempt and an
acknowledgement grant. The credential is 32 random bytes, encoded as base64url;
only its SHA-256 digest is stored. The transient link uses the URL fragment so the
credential is not part of the initial HTTP request. The acknowledgement screen
and POST endpoint follow in the route/UI part. The configured public base URL is
an operator setting; use HTTPS for deployment.

Accepted attempts retain an opaque receipt and suppress resending if a worker
crashes before settling the outbox. A failed response retains only an allowlisted
reason and whether retry is allowed. Ambiguous requests remain unknown. Retries
get separate attempts and grants, use exponential jitter between a 5-second base
and a 60-second ceiling, and remain bounded by the runner's attempt budget.
Retries continue after the next step starts, and never move the independently
persisted escalation deadlines. Webhook
idempotency keys remain stable across attempts; external delivery is at least once.

Acknowledgement can commit while provider I/O is pending. Its cancellation
revokes the outbox claim, but the fenced attempt can still record the late result.
A late Pushover completion queues a distinct cancellation intent, covering the
race where the first cancellation reached the provider before the send did.
If recovery already marked the old attempt unknown, that result remains immutable;
a separate audit event retains safe late evidence without changing its retry.

Each accepted Pushover response creates its own durable receipt polling intent,
including late evidence after recovery, bounded by its acknowledgement grant expiry.
Acknowledgement cancels polling across every attempt of the delivery. A new job-only `wait` result allows a successful pending poll to
reschedule without consuming the consecutive failure budget. Both PostgreSQL
adapters reset that budget under the same token/expiry fence. Outbox work cannot
use `wait`. Receipt reconciliation and cancellation are implemented in
[paging-provider-jobs.md](paging-provider-jobs.md). Production routing persistence
and host registration follow in subsequent parts; sends are not activated yet.
