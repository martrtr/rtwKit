# Replaceable discovery contributors

User steering 2026-12-04: discovery must not know Character or Atlas package
identities, their profile schemas, asset formats, or entity kinds. Owners
contribute their own discovery definitions. Preserve one bounded joint analysis
per observation window and the verified native NPC/location behavior.

## Contract

Multiple-provider `rintawa.discovery.contributor@1`, exact peer point
`rintawa/discovery-contributor/v1`. A contributor is selected by its
stable kind identifier, not its package name. Duplicate claims for one kind
make that kind unavailable; never guess an owner. Each descriptor contains:
kind (namespaced stable identifier), display label, short model guidance,
whether the resulting native item participates in the current Scene, and
bounded catalog/create/read capability. The shared proposal shape is named
entity + public description + cited source entry indices. The observer
builds the structured response enum and prompt from active descriptors.

Commands: describe, list-known (paged exact IDs and names), get-discovered
(exact item ID), begin-ensure-discovered (allocated stable item ID, name,
description), status, release. Contributor grants create explicitly to the
observer principal via the existing owner ACL. Each owner validates and
writes its own native schema, stores its own CAS assets, and retains control
of normal editor operations. The observer never writes foreign storage.
Only one exact attested provider handles a given write. Durable intent and
provenance record the stable kind, descriptor display label, scene-attachment
behavior, and source references. A replacement speaking the same kind and
contract can service future operations without changes to discovery/Core.

The stock Character contributor defines present named non-player actors;
Atlas defines occupied locations. No generic arbitrary data write semantics
are implied by this contract; those need their own owner model. A third
contributor can be added without changing observer code or model enum.

## Invariants and acceptance

- Keep the existing bounded source journal, at-most-one inference, stable
  IDs, owner reconciliation, review and no blind replay. Never infer an
  owner from free-form model text.
- Cap contributor count, descriptor bytes, catalog total, proposals and
  inference input. Unavailable/duplicate contributor must not expose
  its write path. May still process independently available contributors.
- Character and Atlas preserve native records and existing scene behavior;
  no migration for interim discovery model.
- Browser control: same native Mira/West Hall, independent response,
  deduplication/review; add a third independent fixture contributor and
  prove it participates without changing observer implementation. Measure
  paid calls/tokens; must not make one inference per contributor.

The later generic fictional State/automation extension is deliberately
separate: it may contribute a named-entity definition where appropriate,
but arbitrary typed state and scripts are not a discovery owner write
shortcut. See [AI-owned state isolation](ai-world-state-and-automations.md).

## Foreground consistency

The real third-provider browser test exposed a race: a committed player
message can be followed by a running public generation; a background
membership mutation during the capture/revalidation window caused
`stale-context` and discarded the second reply. The existing publication
guard was correct. Do not weaken or bypass it.

Observation may analyze public history independently, but automatic context
mutations need an atomic admission barrier with the selected Execution
owner. Proposed additive maintenance lease: scoped to exact activated
caller, one bounded lease, acquire only if no active run, prevent new run
admission while held, release after short owner write/reconciliation.
Never hold a lease during model inference or ordinary history reads.
A foreground admission may retry only the explicitly known-not-started
maintenance-busy condition with a finite wait; no replay of admitted runs.
Any unknown write outcome remains explicit. Other Worlds unaffected.
Public contract approved by user on 2026-12-04: generic Core/extension changes allowed, no domain-specific scheduler.

Approved barrier detail: expose a separate optional
selected generic Execution-maintenance contract, not a Scene-specific
switch in Core. The exact World/activated caller acquires only while no
run is pending, with a short monotonic lease and bounded renewal while
reconciling the admitted write. Foreground Begin checks the same in-memory
admission state atomically before allocating/admitting a run. A lease does
not grant any foreign owner permission. The normal user-facing client
waits only on the explicit maintenance-busy not-started outcome, with a
finite timeout; other errors retain existing handling. Release before the
next model analysis, and never hold during catalog reads or inference.
Expired/unknown foreign writes are reported, not blindly repeated.

Verified third-contributor acceptance: frozen41,
`target/test-evidence/product-recovery/iteration-41-third-contributor/journey-bCXHKZ`,
exit0. Independent Relic owner added to the test composition, schema
discovered dynamically, three native results and Scene memberships from
one joint request; source preview, independent NPC reply, deduplication,
Keep/retire and automatic disable passed. General concurrency race still
requires implementation and browser revalidation of the approved admission barrier.

Implementation contract: `rintawa.execution-maintenance@1` /
`rintawa/execution-maintenance/v1`, hosted by the same selected activation
as `rintawa.execution@3`. Requests `acquire`, `renew`, `release` carry
a nonnil UUID token, scoped to the attested caller and current World.
Acquire returns `held` with an absolute Host monotonic `expires` decimal
or `busy`; the same caller/token can recover the held lease. Renew returns
`held` or `lost`; release is idempotent. Admission ACL grants each action
explicitly. Lease 45s, maximum 60s from admission; the observer requires
35s remaining before starting a bounded 30s owner operation. Reconciliation
reads confirm membership before releasing. An unknown outcome does not
release the gate early or replay the write; expiry prevents permanent
foreground starvation. Existing publication revalidation remains mandatory
(including arbitrarily delayed/unknown owner writes and manual edits).
Foreground Begin returns `maintenance-busy` before admission; client retries
that exact not-started outcome with the same token for at most 65s and
checks user stop between attempts. No other failure is replayed.
