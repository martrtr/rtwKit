# Psychology

Combined character memory and psychology extension. The product name is Psychology;
existing `rintawa.rtwkit.memory` and service identity are retained.

Optional author inspector for explicit native Character/conversation subscriptions.
Process one captured Chat page on demand. Literal observations preserve entry,
message, revision, role and canonical nullable actor attribution evidence; authored recollections have no source claim.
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
- list-records `{subscriptionId,after?,view?}` (`all` default or
  `active-recollections`, filtered before the page limit); get-record `{recordId}`.
- begin-create-authored `{subscriptionId,recordId,body}`;
  begin-update-record `{recordId,expectedRevision,body,status}` (`active|suppressed`).
- status/release `{operation}`, describe `{}`.

Mutations return existing pending operation shape and terminal committed/failed/
unknown. Process uses subscription ID as its known result identity; compare
revision/checkpoint to reconcile an unknown outcome, never replay blindly.
Record reads also return pending with `itemIds:[]`; poll status for
`{status:"ready",value:...}` or failed, then release. Reads validate the source
through directed Chat queries; unavailable source fails explicitly. Lists return
`{items,next}` with flat DTOs containing `id`; summaries omit full record body. Lists return at most eight matches and
scan at most 64 records per read; a nonnull continuation can accompany an
empty filtered page.

Memory owns subscription-local records, settings and private psychological state. UUID references are private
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
to eight records, 10 KiB serialized result and 64 scanned records. Oversized bodies
are omitted with explicit status, never silently truncated. These are subjective
recollections/authored beliefs, not objective rules or verified witness events.

The generic Execution context projection can additionally supply its existing
bounded public history query. Memory ranks only the selected observer's
eligible authored, extracted and at most two literal fallback records against the latest public
stimulus, excludes duplicated evidence/already-visible literal text, and
fully validates the selected records before disclosure. Its separate query
scan budget is 512 property rows per record kind and 512 KiB of encoded
values, plus the existing recent extraction tail. The result still has the
same eight-record and 10 KiB bound; a partial scan is explicit, not an
unbounded corpus search. No external index or additional inference calls.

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
records, inside the bounded result. Its presentation is limited to model,
revision, valence, activation and stress; internal settings, interpretation
notes, counters and markers are not disclosed. Disabling affect stops its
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
commands. Source-bearing strict schemas use their current versions only. First cycle activation starts at zero
and atomically disables authored affect-v1; old values/markers remain stored.
Reactivation retains cycle state. Only one affect model may be active. Reducing a
threshold caps quiet counters below it without applying decay. Narrator can receive
the active cycle model only under the existing narration opt-in and byte budget.
No private actor data is automatically made available to avatar renderers.

## Automatic source reconciliation

Memory autonomously checks opted-in subscriptions in bounded pages using the existing
Chat source reads. Enabling saves the current head; a user-only head does not start a
batch. A new assistant head can admit one existing processing batch. Memory reads the
captured source window before claiming its head. A complete window smaller than
the configured target waits without writing a claim or incrementing the subscription
revision; a byte-limited incomplete window is eligible to avoid starvation.
Short-window observations are bounded by the in-memory recent reports and expire
after 30 seconds or a changed head/revision. At most one automatic batch per Memory
instance runs at a time, and the page cursor resumes at the next subscription after
that batch. Manual processing remains separately admitted. Before paid analysis,
Memory claims an eligible head through its ordinary revision-guarded owner command
and processes that exact captured prefix. The persisted marker prevents automatic
analysis replay after restart or an ambiguous result. A crash after the claim can skip a batch; use **Update now** explicitly.
No Narrator notification, migration, new queue or World table is involved. Experimental
flags without required nullable `afterEntryId` are rejected rather than converted.

The existing browser enable/disable wire stays `{subscriptionId,expectedRevision,enabled}`.
The owner captures `afterEntryId` itself. Automatic settings/status use explicit
owner admission rules; a package/component name grants no privilege. Original
operation status/release remain bound to caller activation after ACL revocation.
Reports retain at most16 recent results in RAM and are not persisted jobs.

## Private cognition and joint inference

- `get-cognition {subscriptionId}` returns `{subscriptionId,state}`;
  state is null until configured.
- `begin-configure-cognition {subscriptionId,expectedSubscriptionRevision,expectedStateRevision,enabled}`
  uses the existing operation protocol. State revision is null only before
  configuration. Configuration increments both revisions and retains existing
  cognition when disabled.

`rintawa.memory.cognition@1` is an observer/conversation subscription property,
not a symmetric relationship graph. It contains revision, enabled and a value
with beliefs, activeGoal, focus, tension and relationships. Each relationship is
a private directional perception/stance/unresolvedTension with targetId UUID.
Limits are eight beliefs, eight relationships, 512 UTF-8 bytes per text field,
8 KiB cognition value. Invalid output is rejected. Target identity comes only
from the captured transcript's canonical attribution.subject or the observer;
an existing relationship for an absent target must remain exactly unchanged.
Labels are display evidence and never identify a subject. The private model
wire uses a one-based integer target table (observer, first appearance in the
captured attributed batch, then absent prior relationship targets), including
the projected prior state. Inference never supplies UUID relationship identities:
Memory strictly resolves integer entries to captured canonical UUIDs before
validation and transaction construction. Stored and owner-facing records retain
their UUID targetId fields.

Cognition and recollection extraction share one inference, optionally with
cycle affect. Either cognition or extraction can be enabled independently.
The call consumes the selected Character owner's authored name, description and
personality (bounded immutable text assets), prior enabled cognition and cycle
state, settings, and an attributed captured source window. Output contains
`affect`, `recollections` and `cognition`. Disabled analysis fields are null
(or [] for disabled recollections). Enabled cognition must explicitly return
`{"kind":"no-change"}` or `{"kind":"replace","value":...}`. No-change does
not increment its revision. Affected source/record/command contracts use
Chat source@3, Memory subscription@2, record@2, author@2, cycle-process@2,
recollection@2 and extraction-process@2. There are no readers or migrations for
the previous formats.

All inferred analysis requests use mode-specific JSON response schemas on the
neutral inference request@3 contract (using the saved output ceiling); the provider requests structured output
without extra model calls. Constraints cover the model-only integer references
and actual enabled branches. Strict Memory decoding and transaction validation
remain authoritative; unsupported provider/schema or malformed output fails
without prose fallback, repair, retry or checkpoint advance. Cognition is written
from the selected actor's first-person subjective perspective, with the actor's
own desired goals and attitudes, not an outside observation task.

Joint process commits source observations, checkpoint, derived records, optional
affect and cognition as one revision-guarded transaction. Before submission it
revalidates the exact analyzed window prefix and selected Character profile
against their owners. Failure changes no processing state; a lost inference
acknowledgement is not automatically replayed. Cognition describes fictional
subjective interpretation and goals, not authored identity, diagnoses, facts,
or a second numeric affect model.

Narration context includes enabled cognition only for the exact selected actor
and conversation under the same existing subscription and narration opt-ins.
Context reads do not advance psychology and routing does not receive it.
The complete selected projection is fingerprinted for exact revalidation rather
than duplicated in generic contribution provenance. Both the selected context
and the encoded contribution must fit their respective byte budgets; records
are omitted with explicit status before either can displace current cognition. The
author inspector may display saved cognition while disabled; that is not narrator
disclosure. Other branches require independent subscriptions. Each enabled actor
may incur one analysis call per eligible batch, shared with that actor's other
enabled inferred processing.

The **Enable scene psychology** UI resolves selected conversation members through
Scenes and Character owner APIs, excludes the configured player, and explicitly
enables cognition, narration and automatic processing for each selected actor.
It preserves existing settings/cadence, uses an eight-message target for newly
created pairs, reports per-actor progress, and stops on a failed or unconfirmed
operation. Setup itself does not run inference; each enabled subscription's
ordinary after-reply processing starts when eligible.


### World defaults

New stock roleplay templates with Memory seed the enabled World enrollment
policy. Other compositions and existing Worlds with no policy remain off;
the Psychology panel can inspect and change this revision-guarded policy
once, rather than enabling each new NPC separately. The required owner ACL
methods are `get-enrollment-policy` and `begin-set-enrollment-policy`.
A standalone Character has no invented conversation state. Once a non-player
Character is a member of a conversation's effective Scene, the background
owner sweep eventually initializes its absent subscription and empty cognition,
automatic analysis (target eight messages), and actor-only narration disclosure
in one transaction. Setup captures the current Chat head and makes no inference
call. Existing pairs, including disabled ones, are never reset or reenrolled;
every new or forked conversation is distinct.

See [automatic psychology enrollment](../../docs/specs/automatic-psychology-enrollment.md)
for the owner contracts, explicit settings and lifecycle guarantees.
