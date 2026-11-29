# Default narrative dataflow policy

This independent component selects operations through the execution runner. It does
not call domain transports or read World state. Sources, contributors, direction,
inference and publication are bound owner operations. Replacements implement the
same generic contract and are explicitly rebound in the profile; package IDs are
not authority.

The first `rintawa.narrative.request@1` input is `{config,request}`. Config names
allowed binding keys, an ordered contributor list, required/optional status, phase
(`references`, `direction`, `output`), projections and byte budgets. A contributor
receives its own projection, not earlier contributors' output. `relatedRefs` is
separate from original `contextRefs`, so expanded references cannot accidentally
select a different persona. Model choice is opaque and validated by the AI owner.
`allowUnattributed` permits a response without a selected subject; a fixed-speaker
client disables it. `maxOutputs` is bounded to four and the run budget can stop an
exchange earlier.

Data flows through source capture/pages, reference and eligibility contributors,
direction contributors, direction, selected-subject contributors, inference,
required source/contributor revalidation and guarded output. Only the destination
owner returns a successor capture after commit. A known interrupted prefix is
revalidated and may be finalized once; an inference failure remains a failure or
partial run after publication. Stop before inference does not schedule paid work.
Release starts no finalization. No round-robin or private group memory is implied.

Generic `rintawa.context.eligibility@1` values restrict subjects in chunks of at most
32. `rintawa.context.references@1` contains a UUID page and opaque cursor; subsequent
pages use the same binding and captured provenance. Related-reference expansion
is byte bounded and omissions are explicit. Candidate eligibility is independently
complete: a large number of unrelated scene members cannot hide an eligible subject
behind a cast scan limit. Owner captures are revalidated before publication; there
is no cross-owner atomic snapshot guarantee.

Planning sessions are private memory, bounded and bound to the original World,
caller activation and run. A small sequence continuation avoids repeating history
in every planning reply. Terminal/abandoned sessions retire through the existing
step lifecycle or original deadline; they create no World records.

Contract tests cover a foreign facts provider, replacement reference provider,
paging, projection isolation, interrupted publication and no begin replay. The
independent `examples/execution-weather` WASM package and template recipe exercise
third-party facts without edits to runner, policy or Chat. Reproduce stock integration
with `scripts/execution-roleplay-smoke.mjs`; it records its exact temporary artifacts,
HTTP requests, execution timeline and completed checks. No production external MCP
service or private group-memory implementation is claimed.
