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
Provider describe returns `Descriptor`; operation descriptors bind exact schema
identities, read/effect classification, examples, preconditions and concrete limits.
A pending provider reply has a nonempty operation token, null error/receipt and an
explicit cursor. Terminal failures carry an explicit `Failure.outcome`; missing
outcome is not a zero-effect claim. No token is inferred from run/call IDs.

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
World and run: 16 sessions, 192 KiB per session, original deadline at most 120 s.
The continuation is a sequence marker, not copied history. Finish/fail retires the
session. On abandoned planning, runner uses the existing step with stopRequested
and zero remaining budget to reconcile state; its calls are never executed. Cleanup
is bounded by the original deadline and provider TTL, without a durable job table.

`context.rs` defines generic source, context, direction, inference and output DTOs.
Source/context result schema identities cover their capture/page/validation union.
Required contributors expose `revalidate` with their captured provenance/revisions;
source validation and destination atomic guards remain separate. This is not an
atomic snapshot across owners. Context reads are sequential and consume the same
run step/byte budget. Optional omissions are visible.

The browser `ExecutionClient` in `web/domain` uses the existing transport and codec,
requires status cursors, drains terminal receipt pages, and never replays begin.
After cursor expiry it reads the retained snapshot and suppresses repeated delivered
progress. Its local observation timeout does not assert remote cancellation.

A facts contribution is `{id,schema:'rintawa.context.facts@1',value,provenance,revision}`.
For facts, `value` is exactly `{text,sourceRefs:[canonicalUuid]}`.
`id` is a bounded ASCII identifier and `revision` a canonical decimal u64 string;
opaque revision fingerprints belong in provenance. Reference/eligibility schemas
use the same contribution envelope. See `examples/execution-weather` for a complete
independent WASM contributor and template-only binding recipe.
