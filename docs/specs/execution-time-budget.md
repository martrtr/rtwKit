# Execution time budget for serial inference

Status: approved, including configurable per-provider request deadlines.

A stock narrative turn may issue eight serial HTTP generations (four routing and
four actor outputs). AI Provider bounds each generation at 90 seconds. A 120-second
ceiling on the entire turn is too short even for a normally progressing local
model. Increasing only HTTP timeout cannot solve this mismatch.

Keep deadlineMillis an absolute, authoritative profile limit, including all reads,
planning, inference, publication and bounded cleanup. Do not reset it on progress
or silently extend a running operation. Stop, step/memory limits, receipts and
unknown-outcome handling retain their meaning.

Allow profiles up to 900000 ms (15 minutes); keep the generic default at 120000 ms.
The stock roleplay template explicitly chooses 900000 ms for its serial workflow.
Execution owns a small settings pane for authoring the deadline of its profiles.
Its own settings component may list profiles and submit compare-and-set updates
through a dedicated owner set-deadline command. Administrative configure-profile
remains restricted to administrative ingress. Other callers gain no
configuration authority. Only the deadline and revision change; bindings, ACLs,
limits and policy are preserved. Invalid/concurrent edits fail before submission.

The runner service is rintawa.execution@3 at rintawa/execution/v3. Admission
uses an exact caller-generated operation token; begin and recover return the
captured budget. The retired service contract is not advertised.
Expose the chosen run budget in its admission reply so observers use that budget
plus a bounded cleanup/transport allowance, rather than another hidden 150-second
limit. The narrative policy's ephemeral session expiry honors that same initial
budget, bounded by the contract maximum. AI Provider exposes requestTimeoutSeconds per saved connection (1–300 seconds,
default 90), matching the Host HTTP ceiling. The inference helper uses that
contract ceiling plus bounded cleanup, never a shorter hidden 120-second timer.
The HTTP setting covers the entire request, including streamed output; it is not
an idle timeout. A shorter execution budget still takes precedence. Terminal retention is a separate TTL.

Settings report units and scopes: seconds per provider request, seconds per whole
execution. These are the two authorable budgets. Policy expiry and UI observation
derive from the admitted execution budget; cleanup/terminal TTLs are not user
work deadlines. An active run retains its admitted deadline; a saved profile change stops it as
profile-changed, preserving the existing revision guard. Restarting a run uses
the edited budget.

Persistence uses rintawa.execution.profile@2 and configure-profile@2. Core rejects
changing an existing property schema in place. The new schema stores a positive
u32 duration; the operational maximum is validated by the owner and exposed to
the editor, rather than baked into the immutable storage range. This separates
representation from operational policy for subsequent configurable ceilings.

No migrations, compatibility readers or automatic edits of existing World data.
Worlds authored against the retired profile schema are unsupported; create a new
World for this model. Existing @2 profiles can change their authored deadlines
explicitly in Execution settings. There is no special Ollama/package-name branch.

Acceptance: stored representation/runtime operational bounds are validated; profiles beyond 120 s remain valid through
policy session lifetime and UI observation; two separately attributed responses
complete with a real local Ollama model; Stop and a deliberately short deadline
still cancel/reconcile without replay or loss of committed replies. A settings
edit preserves unrelated profile fields and rejects stale revisions and foreign
callers. Full kit includes the settings pane and the updated stock template.

The trusted local-kit installer enables the new settings UI's required
background-task lifecycle when updating a stock package. It compares old/new
verified manifests and grants only background-task to newly introduced web-bundle
UI components, via the native scoped grant CLI. Existing component permissions,
including deliberate revocations, and other capabilities are preserved. This is
local component installation, not a World-data migration or a runtime deadline.

Clock-observation failure is not a timestamp or evidence of elapsed time.
Periodic owner tasks must retain pending work, terminal receipts and expiring
resources on an unavailable monotonic read, resuming ordinary expiry decisions
when a valid timestamp is observed. A single observed timestamp may be passed to
nested work in the same tick. No substitute maximal timestamp, false terminal
outcome, or deadline extension is permitted.

Core execution metadata uses a shared-read/exclusive-write view lock, retaining
its separate lifecycle serialization. Independent live identity/clock readers
must not make each other temporarily unavailable. Nonblocking validation and
resource admission still fail closed during exclusive mutation or poisoning;
blocking metadata reads retain their existing semantics. Preserve generation
identity, ACL/selection checks, resource revocation, and lock order; no retry
or replay of side effects. Verify concurrent immutable reads and exclusive
writer contention plus existing lifecycle/resource/transport checks. This
removes reader-reader contention, not every possible unavailable condition.
