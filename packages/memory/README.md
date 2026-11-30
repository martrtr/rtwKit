# Psychology

Combined character memory and psychology extension. The product name is Psychology;
existing `rintawa.rtwkit.memory` and service/schema identities are retained.

Optional author inspector for explicit Character-card/conversation subscriptions.
Process one captured Chat page on demand. Literal observations preserve entry,
message, revision and role evidence; authored recollections have no source claim.
Narrator can receive bounded active recollections only after explicit opt-in on
the exact subscription. This does not infer that an actor witnessed the text.
Psychology belongs to this same package. The first explicitly authored fictional
model, `affect-v1`, tracks valence, activation and stress per exact subscription.
There is no separately required Psychology extension. Optional inferred affect and
recollection extraction run only after explicit opt-in.

Service `rintawa/memory/v1`, contract `rintawa.memory@1`. New operations require
an explicit owner admission rule for the Host-attested caller and method. Status/release remain bound to the original caller activation.
The generic execution adapter exposes admitted context collection/revalidation;
there is no Narrator-specific after-response notification. Private context is not
an unrestricted actor-parameter public retrieval API.

Methods (camelCase fields):

- allocate `{count}` (1–3); list-subscriptions `{after?}`;
  get-subscription `{subscriptionId}`.
- begin-create-subscription `{subscriptionId,observerId,conversationId}`;
  begin-set-enabled `{subscriptionId,expectedRevision,enabled}`;
  begin-process `{subscriptionId,expectedRevision}`.
- list-records `{subscriptionId,after?}`; get-record `{recordId}`.
- begin-create-authored `{subscriptionId,recordId,body}`;
  begin-update-record `{recordId,expectedRevision,body,status}` (`active|suppressed`).
- status/release `{operation}`, describe `{}`.

Mutations return existing pending operation shape and terminal committed/failed/
unknown. Process uses subscription ID as its known result identity; compare
revision/checkpoint to reconcile an unknown outcome, never replay blindly.
Record reads also return pending with `itemIds:[]`; poll status for
`{status:"ready",value:...}` or failed, then release. Reads validate the source
through directed Chat queries; unavailable source fails explicitly. Lists return
`{items,next}` with flat DTOs containing `id`; summaries omit full record body.

Memory owns subscription and record properties only. UUID references are private
JSON fields, no public actor-memory graph. Checkpoint and observations commit in
one World command; optional inference and bounded automatic source reconciliation
are described below. There is no durable job queue.
Subscriptions do not follow edited/forked chats automatically. Suppressing a
record keeps progress and evidence and cannot trigger reprocessing of that range.

Narration opt-in: `begin-set-narration {subscriptionId,expectedRevision,enabled}`
uses its own `rintawa.memory.narration-author@1` command and increments the
subscription revision. Missing `narration@1` means off. Subscription DTOs expose
`narrationEnabled`. The UI explains that enabling sends eligible recollections to
the configured AI provider. Disable affects future captured requests.

`narration-context {observerId,conversationId}` returns a transient read operation.
An explicit owner admission rule is required to request it. Status/release
remain bound to the original caller activation. Only active records of an enabled,
opted-in matching subscription are disclosed, after checking the Chat source. Result includes IDs,
revisions, checkpoint and `records`, `truncated`, `omitted`. Selection is bounded
to eight records, 8 KiB serialized result and 64 scanned records. Oversized bodies
are omitted with explicit status, never silently truncated. These are subjective
recollections/authored beliefs, not objective rules or verified witness events.

## Authored affect

- get-affect `{subscriptionId}` returns `{subscriptionId,state}` (null before initialization);
  get-appraisal `{recordId}` returns `{recordId,appraisal}` (null before appraisal).
- begin-set-affect `{subscriptionId,expectedSubscriptionRevision,expectedStateRevision,enabled}`;
  expectedStateRevision is null only before initialization.
- begin-appraise `{subscriptionId,recordId,expectedStateRevision,expectedRecordRevision,elapsedSeconds,deltas}`.
- begin-advance-affect `{subscriptionId,expectedStateRevision,elapsedSeconds}`.

These methods require explicit owner admission. Mutations use the existing
pending/status/release protocol. Reconcile unknown outcomes by reading the known subscription's affect
revision and record's marker; never replay automatically. New enable/disable also
increments subscription revision, while appraisal/time advance change affect only.

Axes are integers: valence [-100,100], activation/stress [0,100]. Baseline is zero.
Appraisal deltas are integers [-20,20] per axis; elapsedSeconds is an integer
[0,86400] per command. Every crossed 600 accumulated simulation seconds moves
axes one point toward zero, before applying and clamping deltas. Reads, refresh
and narration never advance time. Total elapsed time and revisions are canonical
u64 strings with checked overflow.

Appraisal captures one exact active record revision in this subscription and
atomically saves state plus an immutable marker. Each record contributes once.
Editing/suppressing it does not undo or replay the past appraisal; a new authored
recollection can express a later correction. Disabling preserves values, time and
markers; ordinary Memory processing remains available. Other chat branches need
their own explicit subscription and have no implicit copy of this mutable state.

Both new properties (`rintawa.memory.affect@1`, `rintawa.memory.appraisal@1`) are
portable within the existing World store. Existing strict @1 schemas are unchanged.
Enabled affect is included in opted-in narration-context even with zero text
records, inside its existing 8 KiB bound. Narrator labels the fictional model and
axis ranges; the private lastRecordId is excluded. Disabling affect stops its
disclosure on future requests. No AI Provider changes or mechanical authority.

Desktop Pet will consume explicitly allowed presentation state and render avatars,
including Live2D inside the story/Web UI. Desktop overlays and real-time Companion
dynamics are deferred. Optional affect-cycles-v1 uses committed processing batches; authored affect-v1
still advances only through explicit time commands.

## Optional AI processing cycles

Psychology analysis is off until explicitly enabled per subscription. The panel
exposes enable/disable, messages per processing cycle (1–8, default 8), quiet cycles
before decay (1–100, default 3), and optional interpretation notes (4096 UTF-8 bytes).
These settings are World-owned and portable. Save settings while disabled does
not enable analysis. Enabling alone does not send an inference request.

- get-cycles `{subscriptionId}` returns `{subscriptionId,state}`; null means not configured.
- begin-configure-cycles `{subscriptionId,expectedSubscriptionRevision,expectedStateRevision,enabled,settings}`;
  settings is `{decayCycles,batchSize,interpretation}`; expectedStateRevision is
  explicitly null only before first configuration. Both revisions change on save.
- Existing begin-process automatically analyzes its next nonempty batch when this
  model is enabled. Process remains available explicitly; the separate optional
  after-reply switch below can also start one batch.

Processing sends bounded transcript text, observer name, prior cycle state and
interpretation notes to the configured AI provider, potentially incurring charges.
Connection/model selection uses existing AI settings. This consent is independent
of sharing recollections with Narrator. Disable stops future analysis and preserves
settings and values; basic literal processing then works without an inference call.

The model returns only per-axis deltas and reinforcement flags. Code validates
strict JSON, integer ranges and flag/delta consistency. Quiet counters increment
for unreinforced axes and move them one point toward zero at the configured
threshold. Reinforcement resets only that axis's quiet counter. One successfully
committed nonempty batch is one cycle. Empty reads, failures and retries do not
advance state; grouping a backlog differently may change its evolution.

State, literal observations and source checkpoint commit in one World transaction.
Invalid response, missing provider or revision conflict leaves all three untouched.
There is no fallback that silently consumes source after a failed analysis. A paid
inference can occur even when a later commit fails. Pending source remains available
for explicit retry or literal processing after disabling analysis. There is no
automatic retry of inference. Release before submission cancels analysis; release
after World submission cannot undo the transaction. Lost begin acknowledgements
may leave an unknown remote inference outcome; do not infer that no charge occurred.

New property `rintawa.memory.cycle-affect@1` and separate configuration/processing
commands preserve the older strict schemas. First cycle activation starts at zero
and atomically disables authored affect-v1; old values/markers remain stored.
Reactivation retains cycle state. Only one affect model may be active. Reducing a
threshold caps quiet counters below it without applying decay. Narrator can receive
the active cycle model only under the existing narration opt-in and byte budget.
No private actor data is automatically made available to avatar renderers.

## Automatic source reconciliation

Memory autonomously checks opted-in subscriptions in bounded pages using the existing
Chat source reads. Enabling saves the current head; a user-only head does not start a
batch. A new assistant head can admit one existing processing batch. Before paid
analysis, Memory claims that head through its ordinary revision-guarded owner command.
The persisted marker prevents automatic analysis replay after restart or an ambiguous
result. A crash after the claim can skip a batch; use **Update now** explicitly.
No Narrator notification, migration, new queue or World table is involved. Experimental
flags without required nullable `afterEntryId` are rejected rather than converted.

The existing browser enable/disable wire stays `{subscriptionId,expectedRevision,enabled}`.
The owner captures `afterEntryId` itself. Automatic settings/status use explicit
owner admission rules; a package/component name grants no privilege. Original
operation status/release remain bound to caller activation after ACL revocation.
Reports retain at most16 recent results in RAM and are not persisted jobs.
