# Execution wire contracts

The Rust types in `protocol.rs` and `configuration.rs` define the exact JSON
shapes from the accepted composable-execution redesign §13. All envelopes reject
unknown fields and duplicate keys, including inside opaque values. Required
nullable fields must be present. Messages are at most 65,536 UTF-8 bytes.

`execution/v1` uses `ExecutionRequest`; `execution-policy/v1` uses `PolicyRequest`
and `PolicyReply`; `execution-call/v1` uses `ProviderRequest` and `ProviderReply`.
Requests and replies use the existing `{ok:true,value:...}` / `{ok:false,error:
{code:...}}` transport envelope. A transport rejection does not establish that an
already-admitted effect was rolled back.

Policy `method` is exactly `step`. Its sequence is a canonical decimal string.
Its required budget `batchLimit` is the pinned profile batch maximum (1–8,
zero in the terminal cleanup step). Step counts are policy round trips, not
provider calls.
Provider describe returns `Descriptor`; operation descriptors bind exact schema
identities, read/effect classification, examples, preconditions and concrete limits.
A pending provider reply has a nonempty operation token, null error/receipt and an
explicit cursor. Terminal failures carry an explicit `Failure.outcome`; missing
outcome is not a zero-effect claim. No token is inferred from run/call IDs.

A policy can verify support for a later operation before starting costly
work. For example, return a policy reply with this `next` value.

```json
{
  "kind": "check",
  "call": {
    "id": "probe",
    "binding": "output",
    "operation": "publish-expression",
    "inputSchema": "rintawa.output.expression@1",
    "input": null
  }
}
```

The runner validates a single plan against the profile and the pinned provider's
descriptor. It never invokes the operation or creates progress or receipts.
A successful check returns a completed result with the configured output
schema and null value and receipt. A descriptor mismatch returns
`unsupported-operation`. A check consumes a step and a unique call ID.
Authorization and domain preconditions still apply at invocation.

Configuration is a revisioned `Acl` or `Profile`. A Host-attested administrative
owner command supplies `{itemId,expectedRevision,config}`. The expected revision
is required and nullable; create uses null and revision 1, updates compare the
current revision and write its successor atomically. A payload field cannot claim
administrative origin. Templates must declare instance-reference paths for ACL
subjects, profile policy and binding targets; Host approvals are separate.

Profile limits may only lower the hard maxima. Only operations named in the
profile are callable. On cancellation, reads and explicitly configured `finalize`
operations may reconcile a known result; ordinary effects cannot start. Release
stops new calls and retains admitted operation accounting through reconciliation.
`finalize` is not implicitly allowed: it must have its own owner descriptor and
profile operation entry.

Status pagination includes the outer ok/value envelope in its 64 KiB bound. Keep
reading from `next` until an empty progress page, even after a terminal status, to
collect all receipts. A large terminal result can be null on receipt pages and is
returned on the final empty page. This never starts the operation again.

A receipt row uses kind `receipt` and schema `rintawa.execution.receipt@1`.
Small values contain `{sequence,callId,binding,receipt}`. Oversized receipt JSON
uses `{sequence,callId,binding,encoding:'json-utf8',part,parts,text}` fragments;
concatenate text in zero-based part order and parse the recovered JSON object.
Fragments remain retained receipts, not evictable transient progress. The result's
receiptCount counts committed calls, not fragments. Progress is a bounded snapshot;
an evicted ordinary cursor fails explicitly and null requests the current snapshot.

Describe metadata verified at a pinned target may be memoized within the run
for exact configured operation, schema and effect matches. Memoization neither
attests domain state nor grants authority; the provider checks ACL at each invoke
and the runner still checks live activation and profile revision.

The runner schedules at most one call lifecycle per activated component within a
batch, including aliases to different binding keys or points; independent owners
can progress concurrently.

Memory is reserved before owner invocation. The configured batch size is an upper
bound; a batch can fail admission when its worst-case responses do not fit the
remaining retained budget. Known tokens are cancelled/released within a reserved
part of the original deadline; the deadline is not extended. At hard timeout,
native queries close and unresolved effects remain unknown. Providers must retain
their own bounded cleanup/expiry; closing transport observation cannot undo them.

Provider cancel includes required nullable `after`. It freezes the provider cursor
observed when the runner accepts Stop; an in-flight later status cannot advance it.
The AI owner uses cumulative UTF-8 byte offsets and projects exactly that prefix,
including when HTTP completion races Stop. This does not undo external cost or
committed owner effects. Other owners may ignore projection while preserving their
actual outcome and receipt. Invalid cursors are explicit errors.

A policy may hold bounded private planning state for its original caller activation,
World and run: the stock narrative policy admits 16 sessions, 192 KiB context
state per session, up to 6 MiB of older history per run (8 MiB aggregate across
its sessions), and an original deadline at most 900 s. Oversized inference
inputs use explicitly granted ephemeral user-resource references.
The continuation is a sequence marker, not copied history. Finish/fail retires the
session. On abandoned planning, runner uses the existing step with stopRequested
and zero remaining budget to reconcile state; its calls are never executed. Cleanup
is bounded by the original deadline and provider TTL, without a durable job table.

`context.rs` defines generic source, context, direction, inference and output DTOs.
Source/context result schema identities cover their capture/page/validation union.
Source history starts at the newest page; each page is chronological internally,
and a non-null history cursor requests its immediately older predecessor. The
stock policy can stop paging at its context/physical/step budget and report omitted
older history while preserving the latest event.
Required contributors expose `revalidate` with their captured provenance/revisions;
source validation and destination atomic guards remain separate. This is not an
atomic snapshot across owners. A successful revalidation returns exactly
`{"valid":true}` with null receipt. Independent revalidations may share a batch
within retained and encoded message limits. Direction/output collections may
share bounded batches when their combined encoded value budgets and envelopes
fit; structural candidates/references and dependent pages remain sequential.
Collection replies use null receipt, and their values must fit budgetBytes.
Optional omissions are visible.

The browser `ExecutionClient` resolves one selected `rintawa.execution@3` provider
for each new run. Missing or ambiguous selection prevents dispatch. The local
`ExecutionReference` includes the operation token and the selected instance,
component and activation. Keep the reference for recovery. Pass the operation
or the caught `ExecutionAdmissionUnknown` to `client.recover` instead of a bare
token. Only the token travels in the request body. Maintenance retries, recovery,
observation, cancellation and release target the original activation even when
another provider is selected. If an unavailable read reveals a replacement,
`execution-provider-changed` leaves the outcome unknown. Reconcile saved state
before starting a new run.

Use `observe` to drain terminal receipt pages and `release` to retire the handle.
After cursor expiry it reads the retained snapshot and suppresses repeated delivered
progress. Its local observation timeout does not assert remote cancellation.

A facts contribution is `{id,schema:'rintawa.context.facts@1',value,provenance,revision}`.
For facts, `value` is exactly `{text,sourceRefs:[canonicalUuid]}`.
`id` is a bounded ASCII identifier and `revision` a canonical decimal u64 string;
opaque revision fingerprints belong in provenance. Reference/eligibility schemas
use the same contribution envelope. See `examples/execution-weather` for a complete
independent WASM contributor and template-only binding recipe.

`begin` admission returns `{operation,status:'pending',deadlineMillis}`. The budget
is captured from the selected profile; the client observes for that budget plus a
bounded transport allowance. Profiles use `rintawa.execution.profile@2`. The immutable schema permits positive
u32 durations; operational validation caps runs at 900000 ms. the generic default remains 120000 ms. The stock roleplay composition
chooses 900000 ms explicitly. Terminal TTL is independent of running-work budgets.

The current runner contract is `rintawa.execution@3` at `rintawa/execution/v3`.
Begin requires a caller-generated canonical 32-byte base64url operation token.
Recover is an exact caller-bound read of the retained admission and its original
deadline; duplicate begin is rejected. No old-service fallback is kept.

### Independent background work

`inference::GenerationClass` names two operations on the same inference
call contract: `generate` for interactive work and the explicitly granted
optional `generate-background` for noncritical automatic work. They use
the same `rintawa.inference.request@3` input and result lifecycle. A consumer
requiring background admission does not silently fall back to interactive.
`inference::background_deferral` recognizes only the exact terminal
not-started/no-receipt response; it never authorizes replay of an unknown
admission or submitted inference.

`rintawa.execution-maintenance@1` is an optional separate World-scoped
contract on the same selected Execution activation. Its `acquire`, `renew`
and `release` accept an exact caller-owned UUID token. A held lease prevents
new execution admission; it does not grant any foreign write permission.
