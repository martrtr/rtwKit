# Stock roleplay execution recovery

Proposed behavior for new stock compositions. Changes to accepted extension contracts require owner approval. The first tranche uses the existing direction selection, provider request, source capture and publication contracts.

## Measured starting point

The archived Russian-language group scene has seven explicit player operations, a two-reply cap and 12 published replies. Counts below come from actual provider stream usage. First content is measured at the proxy.

| Purpose | Requests | Input tokens | Output tokens | Median first content |
| --- | ---: | ---: | ---: | ---: |
| Direction | 13 | 34,938 | 126 | 39.69 s |
| Public reply | 12 | 23,043 | 465 | 17.11 s |
| Observer analysis | 15 | 17,182 | 5,650 | 15.43 s |

The fixture manually ran three observer analyses before each of five operations. Stock automatic enrollment already sets a target of eight new transcript entries. Actual automatic cost, painted first-token latency and Soul-of-Waifu cost require separate measurements. Captured direction payloads repeat the latest utterance and serialize the public cast several ways. An output prompt includes direction-stage facts, selected Character facts and the candidate list. Memory includes database identifiers and checkpoint bookkeeping in model-visible text. [Recorded usage](../recovery/initial-provider-baseline.json) · [Fixture](../../scripts/psychology-roleplay-ollama-smoke.mjs) · [Prompt composition](../../crates/narrative-policy/src/prompt.rs)

## One player action

1. Chat captures the revision, head and player attribution. Scenes owns membership and Character supplies eligible participants. Keep the existing publication cap of three in the stock template, configurable from one to four. Stop, a natural handoff or the cap completes the burst. Only a fresh player action can start the next burst.
2. With one eligible participant, an ordinary exchange needs one streaming inference and zero paid direction decisions. With multiple eligible participants, skip paid direction only for an unequivocal, currently actionable address. A safe initial fast path is a latest player question with a unique leading eligible label and a conservative affirmative question construction. Use the authoritative current roster. Keep quotes, duplicate or overlapping names, negations, conditional instructions, ambiguous multi-party requests and an explicit request to wait on semantic routing. Do not build a multilingual intent classifier from keyword lists. Apply the shortcut to the unanswered head on explicit Send or Continue. If a rule requires the trigger identity, project it explicitly through an agreed contract. The direction owner treats source captures as opaque.
3. For an unresolved public decision, ask once which eligible participant speaks now or whether play returns to the player. Use the committed successor capture before deciding any next reply. A direct actor-to-actor question may get a second, separately attributed response. A personal question to the player ends the burst. The cap ends it locally. A natural-language hold must be heard even in a one-participant scene. At minimum cover an ordinary addressed question, a named request for silence, an explicit decision pause, a multi-addressee exchange, and Continue after each. The existing unconditional single-candidate path needs explicit coverage for the hold case.
4. Each beat streams as the selected actor. Check the source and all required owner fingerprints before publication. A stale head, changed cast, cancellation, known provider failure or ambiguous acknowledgement uses the existing terminal outcome and receipts. Retain previously committed messages exactly once. An invalid completed direction is a known failure. No automatic repair generation or paid replay.

This approach removes provably unnecessary decisions incrementally. A complete prewritten speaker order would commit to later turns before hearing the dialogue. Encoding a hidden next-speaker directive inside public prose would change streaming and disclosure semantics. Measure residual direction cost after the first tranche before changing the direction service.

## What the model sees

| Consumer | Required input | Compact projection |
| --- | --- | --- |
| Direction | Eligible local indices with current labels, narrator/actor roles, short public traits, relevant public exchange and handoff rules | List each candidate and transcript row once. Use small request-local speaker identifiers. Include the latest utterance once. Omit private state and transport fields. Preserve independent public routing contributions and distinct speakers with identical labels. |
| Public reply | Selected actor, authored persona, player and setting facts, current action, relevant lore, recent attributed exchange, disclosed subjective state | Use the output-phase projections. Keep selection and validation metadata in planner state. Encode the selected actor's historical lines as assistant and other lines with distinct external attribution. Include activated lore in its requested position and applicable card instructions once. Skip empty sections. |
| Observer analysis | One observer, authored identity, previous private state, eligible relationship targets and new transcript prefix | Use the existing index maps and constrained output schema. Supply each source entry once with stable local attribution. Preserve evidence indices and the complete checkpointed prefix. A no-change outcome may advance the checkpoint only through the existing validated transaction. |

Render descriptive contributions by their declared schema, never package identity. Character currently dispatches on subject **count**. A single-candidate direction collection consequently returns output-like profile text too. Remove that duplicate at prompt projection. An owner that needs explicitly phase-specific data should use its configured projection or a documented operation/schema boundary. An active contribution in another extension's output phase must still reach the selected actor. Include a replacement cast, duplicate labels, optional lore, selected private Memory and the independent actor-state example in the fixture. A failure to fit mandatory identity, instructions or latest input produces an actionable error before generation. Trim older history, optional examples/lore and low-priority records predictably with measured omissions. Preserve all user data in storage.

For the archived compact-card group fixture, target median direction input at most 1,000 provider tokens and total direction input at most 60% of the recorded 34,938 at comparable beats. These are proposed regression thresholds. Record content bytes and per-section counts locally. Use the actual model tokenizer or final provider usage for token claims. Existing UTF-8 and encoded message budgets continue protecting service boundaries. Large cards and newly registered mechanics need separate coverage.

For short, nonreasoning fixtures, target at most 64 generated tokens for a routing decision, 768 for bounded psychology updates and the user's configured response allowance for prose. These are evaluation targets, with no silent output clipping. Typical recorded psychology completions used 295–526 tokens. Keep the saved model's upper bound and existing explicit truncation failure. The current execution inference request has no per-request output-limit field, although the provider-neutral transport supports one. If measured work requires enforcement, introduce a single agreed request-level ceiling, intersect it with the saved limit and preserve sufficient headroom for models whose hidden reasoning counts toward completion. An unverified reasoning endpoint uses its configured allowance. Exercise both regimes before making shorter caps the default. [Inference contract](structured-inference.md) · [Cost contract](inference-costs.md)

## Automatic psychology and foreground priority

Memory owns subscriptions, checkpoints, enrollment, user controls and claims. Keep the eight-entry default, the existing byte-limited incomplete-window exception and an explicit manual process action. Read the batch first. When too small, avoid the current per-head durable claim/revision write. When eligible, capture and claim the exact observer, head and revision immediately before possible paid work. An unknown admission may have spent tokens. Keep its claim and surface the uncertain result. Only confirmed valid analysis commits the checkpoint. Refresh controls and expiry continue to use the owner's published operations.

Coalesce automatic work by observer and conversation and admit at most one automatic analysis at a time per Memory instance, cycling eligible observers fairly. An inactive observer keeps its own checkpoint. Avoid dropping witnessed events or merging private minds to save requests. Foreground generation starts with the last eligible committed projection. Pass this first through a single-slot delayed-provider fixture, with three observers ready and a foreground action arriving midway. Record which requests have reached HTTP and how long the first visible reply waits.

If an external queue creates measured foreground contention, put admission priority at the selected inference owner. A background caller may defer **before** HTTP with a known unstarted outcome; it keeps its checkpoint and may reconsider the current head after an idle interval. Foreground takes the next available slot ahead of all waiting automatic work. One already-started analysis can occupy an unpreemptible remote slot. Record that delay separately and never cancel and replay paid analysis merely to reorganize the queue. Memory cannot guarantee capacity across independent provider instances or control a remote scheduler. Any new inference admission field needs a versioned owner contract, tests for release/cancel/restart, and an explicit policy for the durable claim on confirmed deferral. Add it only if the contention test demonstrates the need.

## Acceptance and comparison

- **Deterministic browser run.** Complete provider setup, card import, first send, streaming, multiple replies, Stop, Regenerate, reload and 200 mixed turns. In a one-participant ordinary exchange require exactly one public call and zero direction calls. A recognized public vocative requires zero paid calls **before its first reply**. A hold yields zero publications. Never exceed the output cap. Under 429, disconnect, malformed direction, stale edits and cancellation require zero duplicate submissions/publications and a usable next action. Missing usage remains unknown. Capture send, first HTTP, first provider content, first painted nonempty text, final commit and observer completion using correlated clocks. On the local deterministic fixture target p95 UI-send-to-first-HTTP under 500 ms and p95 provider-first-content-to-paint under 250 ms after warm-up. Report host, build and percentiles; investigate misses before setting release budgets.
- **Paired real runs.** Pin both source revisions and working-tree changes, exact model digest/quantization, serving endpoint, context limit, thinking, generation settings and seed where supported. Use equivalent native one-on-one and group workflows in both apps, identical imported card text, actor goals, opening, language, user interventions and completion conditions. Exercise direct address, a question to another actor, repair, a long-range remembered fact, a natural pause and player agency. Measure both ordinary automatic defaults and matched enabled capabilities for memory-dependent scenes. Let automatic work drain on both sides. Do not credit a skipped reply or omitted capability as savings. Run on the same machine, isolate Worlds, warm both once, alternate order and record cache/CPU/memory behavior. No external spend without an explicit budget.
- **Cost and quality gate.** Compare total provider input plus output tokens, including helpers, failed attempts and background work, per matched scenario and per useful published beat. Report cached input separately. Require lower total tokens on the paired workload, with an engineering target of at least 20% reduction; disclose individual scenario regressions. Use at least three paired scenes and repeat runs when budget permits. Have anonymized transcripts independently rated without product/order labels on a five-point scale for relevance, voice, continuity, memory accuracy, reciprocal dialogue and player agency. Require Rintawa's mean at least the comparator's on each dimension, comparable scenario completion, and zero critical invented player decisions, identity substitutions or private-state disclosures. Report individual scores, rater disagreements, sample size and uncertainty. Limited or unmatched samples establish only the measured fixture result.

No Core changes or saved-World rewrites are required for the first tranche. Unsupported retired internal contracts remain explicit. New behavior is accepted when the relevant checks pass through the stock browser workflow and evidence is retained alongside the measurements.

### First-tranche private prompt projection

The existing facts schema and provenance contract are unchanged. Stock candidate facts carry an exact JSON text object with `availableSpeakers` (subject and current label). Stock Character group direction facts carry an exact JSON text object with `speakerTraits` (subject, label, public role and short traits; up to 180 Unicode scalars each from description and personality, excluding ellipsis). These are private compact roster formats consumed by the stock prompt composer: candidate IDs still come exclusively from the eligible list. The direction prompt merges these facts into one numbered roster and emits each history entry once with local speaker numbers. Other facts remain descriptive text; transport source references never enter the stock model projection. The output composer retains an attributed roster of *other* speakers and the full selected output facts, including independent output-phase contributions, removing only identical rendered facts. The selected identity and historical attribution continue using the existing subject identity to distinguish identical names. Other descriptive text (including unknown JSON text forms) is rendered without package-based dispatch. Profile edits and source/cast validations continue to use their original captured fingerprints and receipts.

### Run-local descriptor memo and required-validation barrier

Trace evidence in iteration 1 shows repeated provider Describe round trips and
serial required fingerprint checks on both sides of generation. Amend the
internal policy request Budget with a required `batchLimit` u32, the pinned
profile's configured batch maximum (1–8 in ordinary steps; 0 in cleanup).
There is no compatibility default; old policy/runner combinations do not silently
interoperate. Steps still count policy round trips, not provider invocations.
The runner continues to enforce the entire batch's configured permissions,
schemas, effect classifications, retained reservation, and transport size.

Describe is activation-scoped operation metadata, not authorization or domain
state. After a valid actual descriptor from the pinned provider, a run may memo
the positively verified operation/schema/effect matches of configured bindings
to that exact target (instance, component, point, contract, activation).
A compact fixed-size bitset over the immutable profile's binding/operation
indices bounds retained memory; account for it and discard it at run termination.
Missing or invalid descriptor entries never authorize an invocation. Every
invocation still observes live activation, unchanged profile, owner ACL at
ingress, cancellation and deadline as before. Other runs describe afresh.

Stock required validation is one ordered barrier: source capture first in
logical order, then each required contributor's exact projected capture in
collection order. Calls are independent read operations; dispatch a prefix
together up to the batch maximum, encoded policy-reply/invoke limits, and
remaining retained budget (including the runner's worst-case read response
reservation). Validate each result's expected ID/schema, completion and exact
`{"valid":true}` value before advancing the cursor. Validations return the
small result with null receipt; any failure, malformed or oversized aggregate
fails closed, with no generation/publication after a failed barrier. Do not
infer a validation result from collection or reuse a preflight result after
generation. Preserve batch-one behavior, post-Stop prefix reconciliation and
the destination's atomic guard. No cross-owner atomic snapshot is implied.
This tranche kept collection serial: arbitrary bounded collection replies may
not fit together on the results wire. Later bounded packing is specified below.

Acceptance: matching descriptors avoid repeated Describe within a run, including
declared operations aliased by another binding. Unsupported operation/schema/effect,
stale activation/profile, owner rejection and cancellation cannot be bypassed.
Native policy tests cover batch limits, all required checks, rejected/stale
results and encoded-size packing; aggregate result transport remains bounded.

Integration refinement: one in-flight provider call lifecycle per pinned
instance/component/activation in a batch, including different point aliases.
Calls to independent activated components may overlap. Core owner admission
inspects existing incoming queries and may return `unavailable` on a busy
metadata check; an overlapping alias can fail even though the declared read
operations are independent. Serializing same-owner lifecycles does not turn
unavailable invokes into retries or weaken validation. Regression coverage
verifies same-owner alias serialization and concurrent independent owners.

### Consumer-owned inference output budgets

Real direction baseline produced 126 completion tokens in 13 requests but the
stock adapter declared the same 1024-token ceiling as prose. Request schema @3
adds required nullable `maxOutputTokens`; effective cap is the smaller of the
requested number and saved connection ceiling. Direction uses 256, prose and
Memory null. No hidden fallback or retry if a reasoning model exhausts this
limit. Validate neutral provider behavior and actual request bodies before
claiming any external rate-limit improvement; see structured-inference spec.

### Explicit direction handoff

A single-candidate stock turn currently recaptures the entire successor context
and invokes the director again just to return its mandatory end decision.
Selection schema @2 therefore includes required boolean `continueAfterReply`.
The direction owner sets false when the selected response itself completes the
burst (stock single-candidate fast path); true permits another independent
decision after a committed successor capture. A finished/no-response selection
must set false. The policy honors false only after existing revalidation and
guarded publication, retains cap, Stop and interrupted-output semantics, and
does not infer this decision from the actor count or package identity. No old
schema reader. Group model choices continue to permit semantic handoff decisions.

### Output projection: identity anchors once, memory evidence outside prose

Actual paired output requests still repeat full UUIDs in every transcript entry
and put empty Memory checkpoint/subscription metadata into model text. Keep
exact owner IDs and captures unchanged in policy state. Assign each participant
a short local history label, linking it to their one canonical identity anchor
in currentResponse or the roster (including history-only participants).
Historical display names remain explicit and duplicate names distinguishable.
Canonical anchors preserve Memory relationship target references; do not
rewrite arbitrary descriptive text. Memory renders only selected semantic
recollections, psychology and cognition, omitting owner revisions/checkpoint
and evidence IDs from prompt text; its full selected-state fingerprint and
source references remain in provenance for exact validation. Empty disclosed
state renders a small explicit absence, not a persistence DTO. No schema,
storage, ACL or source validation changes.

Keep group exchanges short so other actors get a separate turn, but a sole
speaker follows the authored story length/style within the configured output
ceiling. Do not invent the player's posture or gestures; the real paired
fixture found a narrator introducing unprovided standing posture. This is
prompt guidance, not a semantic guarantee; evaluate actual transcripts.

### Observed repetition in completed group diagnostic

Iteration 4 finished two matched turns but selected Kaya twice consecutively,
then Kor repeated her prior sentence verbatim. Stock direction treats one
published beat as that actor's complete response for the immediate exchange:
after a committed actor beat in a multi-participant burst, that same actor is
not a candidate for the very next decision. Other actors may respond, the actor
can return after someone else speaks, or the director can end. The first
decision of a new player action is unchanged. This is stock direction behavior,
not a Core constraint or restriction on replaceable direction owners.

The model-visible group history is one explicitly historical chronological
data message, with exact selected-actor perspective marked by identity and
short local aliases. It is not interleaved as previous live assistant
completions that a small model may reproduce. Preserve every retained entry
and identity anchor; keep the ordinary single-character conversation style.
Explicitly advance the latest new event or question instead of repeating an
earlier response. Validate these changes against actual matched transcripts,
not just shortened prompt bytes; no paid repair generation or text replay.

### Core latency measurement before further transport changes

The actual call trace identifies 9 serial capture/context/direction stages
and a required validation barrier before inference, but browser status timestamps
cannot distinguish broker transit from cooperative owner/policy scheduling.
Add opt-in Core trace targets for monotonic query boundary and runtime sweep
intervals only; no request payload, credential, endpoint or user text; no
new transport metadata, behavior, retry or public API. Correlate existing
outgoing/incoming deadline+activation tuple, discard ambiguous collisions.
Compare untraced and traced controls, report instrumentation perturbation.
Do not introduce a direct local route until material broker cost is measured.
Existing relative wake-delay accumulation is a candidate only after measuring;
any correction preserves scheduling, quotas, lifecycle, and actual deadlines.

Iteration6 real group diagnostic still showed an actor borrowing another's
goal (Kor says she fears the other actor leaving, contrary to her own card).
Direction needs bounded roster traits; public output does not. Stock output
roster now contains only identity/role anchors, not unselected actors' trait
sketches. The selected complete profile and legitimate scene/lore/subjective
extension facts remain. This matches the single-active-card principle without
removing independent generic contributions or changing capture validation.

### Measured scheduling recovery

Trace/control artifact core-timing: 157 uniquely matched directed successful
pre-inference requests across two turns. Broker-to-ingress median 0.414ms,
p95 0.670ms; owner wait 11.712/20.733ms and caller wait 10.381/22.254ms.
Runtime sweep median 8.518ms, stale relative delay 2.227/8.214ms
(median/p95), 487 sweeps; task due-lateness 6.922/17.017ms. Traced first
HTTP ~3.0s vs untraced ~2.85s with another long test running. No direct
transport rewrite is justified. Correct relative wake accumulation by
tracking absolute due instants across serial component and host pump work.
Return saturated remaining time at the end, preserve None and real callback
errors. Existing scheduling semantics and deadline authority unchanged.
Runner may transition immediately from completed local policy/read states
to the next safe admission, within a bounded callback, without polling a
pending query repeatedly or retrying an admitted effect. Retain profile,
activation, ACL, deadline, memory/step and cancellation checks. Measure
before/after on actual browser fixtures, not synthetic microbench only.

### Direction beat focus (quality refinement)

The measured group director chose correct actor IDs but returned the same
generic "write next response" instruction even in the repair turn. To use its
already-paid reasoning, a subject decision may include a short descriptive
`focus` (one bounded sentence, no other actor's actions or scripted dialogue).
Selection maps it into the existing instruction data field; candidate identity
and publication guard remain authoritative. Omitted/null focus is a valid
generic decision, not an additional request or repair. Invalid oversized or
control-character focus fails the existing strict decision validation. Test
same actor mapping and actual model quality/cost; no extra inference call.

### World creation acknowledgement recovery

Actual iteration8 group fixture created a durable World, but the shell got
`unavailable` and left the create modal open (same named World appeared in
rail). A repeat submission could duplicate it. The shell allocates a fresh
canonical nonnil UUID before its one template-create attempt; required
`worldId` on the existing permission-reviewed JSON request is the intended
new World's identity. Host stages/publishes exactly that ID and never
replaces an existing directory; independent CLI creation remains Host-owned.
No separate idempotency registry or migration. After uncertain acknowledgement,
shell reconciles by exact ID using authoritative reads, not a title match,
never replays the create mutation. Once the World is observed, continue cover
handling and activation against that ID; missing/unavailable read retains the
pending reconciliation obligation and offers explicit read/review, not a new
world submission. Known unstarted rejection permits correction. Confirmed
World remains visible even if cover/activation fails. Verify same-ID collision,
permissions, lost create acknowledgement and actual new-world workflow.

### Bound independent context collection replies

Iteration8's foreground HTTP still began 2.17–2.24s after Send. Stock output
collects are independent after selection: each receives the same captured
state projected by its own config; Direction facts similarly cannot alter
eligibility or related refs. Pack only consecutive same-phase Direction or
Output collections, in configured order. Candidates, References, dependent
pages and any first call unable to share a bounded batch remain sequential.
Honor the exact batch limit, encoded combined plan and invoke caps, and runner
retained read reservation. A collection's `budgetBytes` bounds its serialized
JSON value (including escaping); bound the next policy request using the sum
of those bytes plus worst-case CallResult wrappers, bounded escaped failure
codes, and fixed policy-request envelope. A compliant collect is read-only
with null receipt; any oversized or malformed owner value is not admitted as
context (optional omission or required failure as before). An invalid aggregate
too large even to return to the planner fails closed at the runner. Do not trim
or omit requested collections for packing. Match the exact planned result
count and ordered IDs before merging results, and preserve original source order,
required capture fingerprints, optional diagnostics and phase boundaries.
No wire or storage schema change. Check 24KiB+24KiB packing, 56KiB-bound
sequential fallback, batch=1, escaped request/response and retained bounds,
optional/required failures and structural dependencies.

### Grounded recollection detail

Actual hybrid local memory probe generated a valid extracted recollection
about the copper key, citing its source message, but omitted the stated
location. Improve extraction guidance to retain distinguishing details, and
on owner commit append bounded verbatim snippets of the cited captured
messages to the editable recollection body (up to 512 extra UTF-8 bytes,
within existing 4096-byte body limit). Prefer player source snippets first;
no uncited message or additional inference. Label them as quotations, not
world truth, retain the exact existing evidence references/revisions and
transaction checks. This is a subjective historical snapshot, not a second
authoritative transcript. Existing persistence schema remains unchanged;
author edits remain authoritative and can remove/correct quotes. Test exact
short source retention and UTF-8 bound; verify actual recall beyond public
history through browser.

### Psychology inspector pagination

The Memory owner exposes two views of the same subscription records through
`list-records`: `all` (source history and removed records, default) and
`active-recollections` (authored/extracted active records only). Filtering
happens before the returned page limit, not in the consumer. Both preserve
ascending item-ID cursor semantics, a maximum of eight results and at most
64 scanned records per read; an empty page with a continuation does not
establish absence. The normal Psychology view requests only active
recollections; the advanced source inspector reads the all-record view on
demand. Both retain existing Chat-source validation and admission. No
inference, storage changes or migration are involved. Verify a subscription
with eight transcript observations preceding an extracted memory shows that
memory immediately, with bounded paging and suppressed items excluded only
from the main view.

### Directed transport scheduling tolerance

Iteration11's 200-turn browser fault-free phase failed on turn 75 before
any public HTTP request while a local CPU model competed for resources.
The provider was not rate-limiting; the Host reported a late Zenoh reply
and the execution surfaced unavailable. The exact failing query is not
identified by existing logs. A discriminating real Zenoh test with an
already checked-out directed query and a 750 ms owner scheduling delay
fails on the current 500 ms route deadline (InvalidHandle).

Keep the existing 500 ms synchronous and broadcast/discovery deadline.
Same-scope, exact-activation directed **polled** calls get a two-second
admission-to-reply deadline, including control queue/dispatch time. This
is an internal resource bound, not a new generation budget or a retry
policy. Successful calls still complete immediately. Existing owner
ownership, limits, exact-sender attestation, revocation, handoff checks
and cancellation remain unchanged; no effect invocation is replayed.
Log the actual transport error and target contract on execution poll
failures (no payload, identity or credentials). Verify the delayed
directed reply reaches the exact caller, existing expiry/revocation tests
still pass, and repeat actual browser reliability under measured load.

### Direction-only context applicability

The measured one-actor pre-HTTP trace includes a Character direction
collection even though stock Direction chooses without inference. The
Character owner interprets a one-subject collection as full output-profile
context, so the same potentially large profile is read twice and the
direction-only 16 KiB bound can reject a supported large card.

A stock narrative-policy context binding may specify
`minEligibleSubjects` (1..512, only for the Direction phase). The
condition is evaluated after candidate/reference resolution from the
same captured eligible set. Omission is unconditional applicability,
not an optional failed read; inapplicable bindings issue neither collect
nor revalidate, and no omission warning is recorded. Unspecified means
always applicable. Stock Character direction sketches require two subjects;
stock output retains full selected profile and validation. Other direction
owners/contributors can require context for one subject without changing
Core. No effect or provider call is skipped by this condition. Verify
single/candidate-filtered/multiple cases and actual browser execution.

### Direct single-NPC question in a scene with a storyteller

Iteration12 paired single reached direct Kая output, then made an
additional paid direction call and generated an unwanted narrator beat
inventing the player's posture. Another paid direction selected Kая
again, before the interrupted process could finish. In the stock
direction owner, for an unequivocal leading direct request to the only
NPC in a scene with exactly one other eligible subject identified by
the complete, unambiguous roster as narrator, return control after that
NPC reply. No extra narration or direction is required. Other group
situations, unavailable/ambiguous role metadata, explicit group
requests, and direct address to the storyteller retain semantic
continuation. This uses existing Selection.continueAfterReply, not a
new contract. Generic output instructions distinguish profile mentions
from actual public participants and preserve the latest player's
identity when answering their question. Verify actual single paired
scene, including explicit hold.

### Explicit two-person exchange

The measured group fixture repeatedly spends one direction call per NPC
beat and a further narrator beat despite the player's explicit request
for the two named NPCs to converse. Stock Direction may resolve only an
unequivocal leading two-name reciprocal instruction ("talk to each other"
/ "поговорите друг с другом", including a colon-delimited topic), or
a standalone reciprocal instruction when the complete role roster has
exactly two NPCs and at most one storyteller. In the named case both
names must resolve uniquely to distinct eligible subjects, independently
of roster order. In the implicit case use the stable eligible order.
The first selected subject starts the exchange; capture is refreshed and
the second selection requires the first exact subject's newly committed
reply directly following the same user action. The second responds to
that reply and hands control back. The configured maxOutputs remains
authoritative. No paid director call, automatic third narration, hidden
queue, or multi-speaker completion is needed. Any ambiguous/incomplete
roster, unsupported wording, changed membership or history, explicit
pause, or other free-form group dialogue retains normal semantic
direction. Test both selections, exact speaker identities, ambiguous
fallback, cap and actual streamed separate replies.

### Exact execution admission reconciliation

Iteration15 actual browser fixture dropped the successful owner admission
reply while the mock provider was still waiting to emit its first token.
The old UI reopened an unguarded composer, allowing a second generation
despite the first already running. Raw journey-EQdw65 has exactly one
admitted HTTP request with no first chunk yet and the failed assertion.

The execution service becomes `rintawa.execution@3` at
`rintawa/execution/v3`. Begin requires a caller-generated canonical
32-byte base64url operation token; the runner still generates its
separate internal UUID and captures the actual profile deadline.
Admission remains single-use, bounded, ACL-checked, and bound to the
exact caller activation. Duplicate tokens are rejected, not replayed.
`recover {operation}` is an exact read of that same caller-owned live
or retained terminal slot, returning the original admission DTO and
captured deadline. Foreign/released/absent tokens are indistinguishable
invalid-operation. No storage or durable job ledger is added.

The browser creates one random token before begin, never repeats the
mutation, and attempts exact recovery if acknowledgement or parsing
fails without known non-admission. A recovered operation uses normal
status/cancel/release and streams exactly once. If recovery remains
unconfirmed or status observation is lost, guard chat mutations and
offer an exact Check reply action before review/resubmission; preserve
the operation while observation is uncertain. If the owner explicitly
reports no retained operation, reread the conversation and require user
review, never infer failure from absence. Existing terminal unknown
handling remains. All stock callers/template/settings move to @3; no
old API or migration. Verify lost acknowledgement with delayed provider,
a single admitted request and full streamed/committed reply, plus
foreign/released/collision and known non-admission cases.

### Latest public event in group prompts

Iteration16 real group completed with 8484 tokens/8 calls (vs reference
28788/10), but Kor's second reply copied Kaya's preceding phrasing
nearly verbatim. On that exact synthetic recorded request, same local
model/digest/seed, a replay with the latest public event separated from
older historical rows produced a more directly addressed new response
(1342 input/64 output vs recorded 1299/56). Role-aligned replay used
1222/62 but retained some of the borrowed fear phrasing. This is one
diagnostic, not broad quality proof. Keep group history as descriptive
data, emit the final public row once as latestPublicEvent when the
capture ends in a speaker row, and instruct the selected persona to
respond to its meaning with new words. Preserve all earlier rows,
identity anchors, and data-row order; if the last row is descriptive
data, keep the original historical block. Single-character history is
unchanged. No repair inference or output dropping. Retest actual
matched group and continuity before claiming improvement.

### Explicit directed questions and handoffs

The real continuity fixture exposed an incorrect first speaker for
a leading unambiguous vocative conditional question ("Кор, если ...,
где ...?"). A positive, uniquely addressed question ending in a
question mark now qualifies for the existing direct first-speaker
path even if its first clause is conditional. Negative/wait directives,
ambiguous labels, incidental mentions and multi-recipient questions
still require semantic direction. Explicit "A, ask B why/where/etc."
(and Russian equivalent with exact eligible names) is a bounded
two-person handoff using the existing exchange mechanism. A asks the
requested question; B answers their newest committed reply; no automatic
third beat. Require exact distinct current labels and a recognized
interrogative clause; otherwise use semantic direction. No model call
or new persisted state is needed for either unambiguous routing choice.

### Bounded Chat message page reads

The actual long-fixture latency increases as the retained transcript
reaches 32 entries. Chat's owner page currently opens separate World
read snapshots for message and attribution of every row (up to 64
property reads per page), even though the existing World-data API
supports a bounded multi-item/property snapshot. On the completed
synthetic 32-message SQLite fixture a read-only direct query microbench
measured 26.2ms median for 64 separate connections vs 1.67ms for one
batch; this is not the full Core/guest timing. Batch the existing Chat
read path for both public page and source window, preserving exact
message/attribution ownership, occurrence order/IDs, cursors and encoded
page limits. Start with remaining bounded IDs, halve only on explicit
message-too-large, and consume the successful prefix lazily so a
byte-bound page does not load later batches. For one item whose combined
host response exceeds the bound, separate its existing message and
attribution reads to preserve each property's independent budget.
Missing/duplicate/foreign properties and other errors fail explicitly.
No Core ABI, storage, migration or cross-owner change. Verify pure
decoding/size splitting, actual long/large-message behavior and compare
opt-in World-data timing on the frozen pre/post artifacts.

### Reuse an idle SQLite reader, not a snapshot

Actual large-card World-data trace during overlapping load recorded
354 load-property calls in one pre-provider window (738.6ms aggregate),
13 batched reads (31.4ms), all non-nested World-data host calls 881.9ms,
no redundant character-direction phase. This includes concurrent
background work and is not additive foreground SQL time. Storage
currently opens a read-only SQLite connection per read/snapshot; the
existing microbench also isolates opening cost. Keep at most one idle
read-only connection per active storage, take exclusively for a read
or snapshot and begin a new transaction for each snapshot. Return it
only after successful rollback/autocommit; on failure or contention
discard it. Concurrent snapshots still own independent connections
and pin their original views. A weak return reference cannot retain
the storage or idle cache after stop/delete; explicitly close idle
connection before releasing writer ownership. No data/result caching,
schema, public ABI, ACL or freshness change. Verify old/new snapshot
visibility, reuse, rollback/autocommit, independent concurrent views,
existing storage tests and actual browser trace before/after with
identical kit. Timing diagnostics remain opt-in and payload-free.

### Singular direct address in group scenes

Iteration19 real group output repeated Kor's earlier response verbatim and
had the storyteller repeat Kaya after the player explicitly requested Kaya's
explanation. A positive, unambiguous leading singular address (including a
separate final speech-request clause and incidental references to another
actor) selects only that speaker and ends the burst after their committed
response when the complete attributed role roster is available. Additional
vocatives, ambiguous names, negative commands, and free-form narration fall
back to semantic direction. Explicit two-person handoff still takes priority.
Incomplete/unattributed roster retains the existing semantic continuation.
No new contract, persistence change, or extra inference. Verify actual named
question and follow-up, separate group exchange, and ambiguous routing tests.

### Background notification polling

Iteration19's actual pooled 20-turn traced browser control issued 1191
`transport.poll` calls (about 60 per turn) with median round-trip 41.5ms;
these invalidation reads compete with explicit Chat/execution traffic.
Increase the generic visible observer's notification polling cadence
from 200ms to 500ms. Explicit `refresh()` still invalidates immediately,
periodic authoritative reconciliation, visibility gating, subscriptions,
backoff and write semantics are unchanged. Execution progress polling
remains unchanged; no delay to provider streaming is introduced here.
Measure actual 20-turn browser before/after and preserve external owner
changes/hidden-view and cancellation behavior. Revert if the measured
tradeoff is adverse.

### Native comparator-driven prompt and continuation refinement

Native ST actual same-model reference measured 964/1955/1865 total tokens
(single/group/continuity), versus Rtw965/3505/9499. Rtw's relative blind
quality higher, but first simple output input920 vs154 and freeform first
continuity statement consumed 3 director +3 output calls; this is excessive.
Guard-only replay iteration25 reduced input but worsened recipient/handoff,
so reject that candidate. Focused iteration26 replay reduced 205–304 input
tokens per public response, exact literal why-question and key recall,
first direction chose relevant key acknowledgment + continuation false;
weaker pronoun/recipient errors still possible. Use its compact history
column tuples with explicit column names, exact chronology/identity/ownReply,
separate latest public event unchanged, unknown contributions intact; use
separate short actor/storyteller guards, retain authored single-speaker
story length. Explicit named ask includes bounded descriptive target name
and recognized question clause (match normalized case; fallback generic if
long); does not execute the question or answer other participant. Existing
exact two-person exchange stays first and cap/stop/revalidation unchanged.

Private model JSON direction can choose boolean continueAfterReply;
false or absent ends after committed reply, true allows a subsequent
independent decision only below cap. No extra model repair call. Existing
public Selection already carries this boolean; no change to binding/owner
schema, storage, permissions, extension substitution. Prompt prioritizes
latest player action, no mechanical rotation or invented conflict. Test
malformed field, cap, ordinary fact, explicit ask and named question;
real paired browser scenes and quality/usage, large-card, long history,
full 200/fault regression. Do not claim parity with ST until measured.

Iteration27 actual compact candidate completed the one relevant first
fact reaction and literal named handoff, but final Kor replied only "I
know where it is" and omitted location. Isolated replay of that exact
failed request with targeted direct-question grounding returned precise
blue cup/windowsill and correct player attribution. Add this grounding
only to explicit direct selection: when asked about an established
public fact, state the requested concrete detail before character
reaction. No forced invented fact or global memory truncation. Actual
full scenario must pass before accepting candidate.

Iteration28 separate synthetic World produced different handoff wording
with same model/seed, still a question but not the requested why; actual
assertion failed. Full opaque UUIDs differ between otherwise identical
fixtures and cost tokens with no prose value. Retain short alias for every
participant and emit canonical ID in its identity anchor only if actual
model-visible history, context, direction or authored text references it.
Exact referenced IDs remain verbatim (no rewriting); unreferenced IDs
stay in policy state/receipts, not prompts. Test duplicate display names,
unreferenced absence and referenced exact anchor. Explicit named ask
instruction now preserves the actual question rather than inviting a
different paraphrase. Repeat actual paired scenarios independently;
check stable prompt hashes where inputs/actual prior outputs equal.

Iteration29 actual all three scenes passed functional checks and greatly
reduced tokens, but first Kaya claimed the player's key placement as her
own and final Kor attributed it to Kaya. Generic ownership/pronoun guard
replay iteration30 failed. Exact failed first-request replay iteration31:
plain explicitly player-attributed latest event alone still failed; add
specific "player's own action is not yours" direction and it acknowledged
Mart's actual placement. For latest player event only, quote its exact
words once, explicit player identity rather than generic JSON role row;
append conditional attribution guidance to the existing direction data.
Other latest actor events remain structured, prior tuples/grounding and
identity/provenance unchanged. Test exact quote, no duplication, actual
full scenes and evidence; no semantic retry or fabricated result.

### Exact-byte profile validation reuse

Iteration24 actual 5-turn Core trace, mapped isolated component instances
to package names: Execution callbacks 3297.5ms across five preHTTP
windows (507 callbacks, median5.178ms), other backend ~=350ms or less.
Execution repeatedly loads, duplicate-key parses, deserializes, validates
and re-encodes complete profile even when only checking revision.
Keep each fresh authoritative load (same boundary and failure handling).
Reuse previous validated revision only if exact item ID AND complete raw
property bytes are equal to that successfully validated before. One entry
per activated service, bounded by existing 64KiB message, clear on start,
stop or validation failure. Changed data with same revision is fully
validated; no shortcut on revision alone, no change to owner data,
permissions, operation lifecycle or external contract. Actual browser
20-turn traced control on frozen before/after, compare Execution callback
and end-to-end timing/CPU, reject if no material improvement. Native test
changed/malformed same revision, duplicate keys, different item, new
revision, existing runner freshness/cancellation tests.
