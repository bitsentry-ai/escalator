# Durable paging dispatch

`PageCreation` writes the operational incident, immutable page policy, every
escalation deadline and the opening audit in one transaction. Retrying the same
incident ID with the same content returns the original page; reusing that ID with
different content fails. A racing unique insert reads the winner only after its
own failed transaction has rolled back. Policy edits never rewrite existing pages.

`PageAdvancement` locks the page, validates the persisted work claim, then reads
routing through the same scoped transaction. The host implements database reads;
the package owns schedule resolution, contact ordering and escalation decisions.
A missing schedule, disabled responder or lack of enabled contacts produces an
explicit uncovered step. On-call duty remains independent of working hours.

Responders are selected at the step's original deadline. The first resolution
freezes recipients, contact IDs and channel choices. Contact priority sorts low to
high, with contact ID as a deterministic tie-breaker; one route is selected for
each recipient. Only opaque secret references and their approved binding IDs enter
the outbox. Provider addresses and credentials remain in the secret store.

Each step has its own durable job, and a job pages only the people of its own step.
A step never cancels a page of another step and never waits for one. Only an
acknowledgement or a resolve cancels pages. After downtime every overdue step pages
its people, in the order of the policy. The one exception: a late fallback step or
reminder is recorded as skipped when the next one is due too, because both page the
same fallback people. A step that uses up its retries is tried again every minute until it
is recorded or the page is closed. Concurrent or reclaimed processing cannot replace
frozen recipients or create another logical delivery. A clock rewind after claim
retains the unprocessed deadline by requesting retry. Fallback exhaustion stays
visible and never resolves the incident.

This part does not register production handlers. The next T2.5 parts supply
provider dispatch, attempt/grant persistence, receipt acknowledgement and
cancellation execution. Routing persistence and runtime adapters must use the same
physical transaction as paging; a second pool connection is not an implementation
of this port. Late provider acceptance after cancellation still requires a fresh
attempt-specific cancellation intent in the provider dispatcher.
