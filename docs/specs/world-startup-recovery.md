# World startup recovery

Browser baseline (isolated Host, frozen Kit 33): cold create/activate 39.5s,
restart 38.2s and 37.7s. Instrumented composition spends ~32s compiling
the same twelve WASM components; world runtime preparation takes ~160ms.

Reuse immutable compiled code within a Host engine, keyed by SHA-256 of
the received bytes, with the same Wasmtime configuration. Retain at most
32 entries and 64 MiB of input-byte weight. Failed compilations never enter
the cache. Continue existing artifact verification and size checks on every
load. Instantiate fresh linkers, stores, memory budgets, host services,
permissions and lifecycle state for each component. No persistent World
data or SDK contract changes.

Acceptance: native cache identity/miss tests and isolated browser cold and
two warm activations, including retained isolation and actual elapsed time.
Measure cold independently; this cache alone does not fix the first
compilation or event loop responsiveness while it runs.

Actual in-memory candidate (Core cache / frozen Kit 33): cold 40.3s,
restarts 1.333s and 1.404s, composition ~0.6s on each restart.
With the revised shell (Kit 35) no error alerts occurred during all three
activations; cold timing was 51.85s under concurrent browser workloads,
restarts 2.281s and 1.805s.

Next, enable Wasmtime's own on-disk compilation cache for the trusted
local Linux Host, inside a Host-owned private directory, with its native
compatibility keys and eviction (128 files / 256 MiB soft limits).
No custom native-code deserialization; cache failure is nonfatal.
No World data, guest state or user credentials enter the cache.
Validate a second Host process against the same package bytes. This
still does not make first-ever compilation nonblocking; that requires
background compile preparation with existing lifecycle reconciliation.

### Nonblocking cold preparation

For deferred browser World activation, keep the existing desired-state
request pending while one bounded native worker compiles the enabled
composition's verified built-in WASM artifacts. The worker receives the
immutable compiler handle plus store path and exact digests; it never
registers components, instantiates guest Stores, calls guest code, reads
World contents, or changes permissions. Host owns the lifecycle lease and
profile snapshot; the existing main-loop activation consumes that snapshot
after preparation. The public synchronous native activation entry remains
synchronous. A superseding stop request prevents activation; completion
never clears a newer different request. Other active worlds and baseline
RPCs remain serviced; stops for other worlds do not wait for compilation.
A single job bounds concurrency; no detached retry swarm. Preparation
failure is the ordinary lifecycle error, never a partial World activation.
On Host shutdown release the preparation lease and discard the result;
pure compilation has no World resources. With compositions larger than
the in-memory cache, ordinary activation may need disk-cache reads or
compilation of evicted components; measure stock Text Roleplay first.

Acceptance: pending state visible throughout preparation, no stale
activation on stop, no guest state reused, a browser action in an already
active World succeeds during cold preparation, and cold activation plus
warm restarts still succeed. No SDK or external wire fields change.

Verified implementation: `world-start-background/journey-QblzqQ`
(under product-recovery evidence). 31.835s first compilation, fresh Home
mount/read 335ms while authoritative status was pending, warm
1.717/1.700s, second-process 2.183s, zero shell errors. Native lifecycle
queue/supersession 4/4. The real UI test proves baseline responsiveness;
separate active-world interaction coverage remains desirable.

Root socket recovery is bounded to three attempts using the existing session
credential; do not replay domain operations or reconnect after logout.
Keep the root App and its known pending creation ID in memory, refresh the
catalog from the new bridge and remount only authorized extension surfaces.
The existing sandbox frame lifecycle closes frames on transport failure;
unsaved in-frame drafts are not yet guaranteed recoverable after a real
socket loss. Do not claim this reconnect change makes such drafts durable.
Acceptance: inject one actual socket close, observe automatic fresh
authentication and same World surface, with no repeated lifecycle request.
