# Proposed transport-ready task pump (approved 2026-12-04)

## Evidence and purpose

Iteration24 actual 5-turn trace: 260 matched directed queries (~52/turn),
median broker transit 0.273ms, owner scheduling 4.945ms, caller scheduling
10.25ms, full query 17.387ms. Runtime task due-lateness median5.625ms,
p95 16.656ms. Current periodic tasks all use minimum allowed 10ms;
changing that permission/budget or adding a direct transport path is not
justified. The current product's 20-turn control p95 send→HTTP 2272ms;
target500ms remains unmet. Need measure incremental improvement, not
promise reaching500ms from this mechanism alone.

## Proposed additive contract

Add one optional SDK runtime-tasks operation `spawn-transport-pump` with
the same interval/handle/error contract and permission/quota as
`spawn-periodic`. The caller explicitly opts in to an extra cooperative
wake when new ready polled transport work becomes visible for its exact
active execution context. Ordinary periodic tasks retain timing and
behavior. No new guest thread, no lower minimum periodic interval, no
package-name special cases, no mutation replay, no storage changes.

A ready event is a previously unseen incoming queued (not checked-out,
not expired) query handle or outgoing terminal-ready result handle owned
by that exact principal/scope. Host uses the existing polled state,
nonblocking acquisition, and bounded readiness snapshot; no new queue or
payload exposure. Per task, remember the last observed ready-handle set;
a newly ready handle is an edge. Consuming the edge schedules at most one
callback in that component sweep, even if the guest does not consume its
work. A stale unchanged ready handle cannot cause repeated immediate
wakes. Periodic fallback still processes timeouts, asynchronous HTTP,
World-data tickets and other due work. Reschedule periodic due time only
for ordinary due callbacks (extra wakes do not postpone the fallback).
When transport state cannot be observed, rely on periodic fallback.
Keep exact activation/scope ownership and existing permission revocation,
stop, quarantine and cancellation cleanup. No early wake for another
component's work, unknown handle, retired activation or checked-out query.
Host's existing bounded runtime pump remains the scheduler; do not add
an unbounded busy loop or a new transport thread. This is an optimization,
not a delivery guarantee; callers still observe authoritative results.

## Scope and acceptance

Opt in stock backend query pumps only; independent compatible extensions
may use either task mode. Keep existing lifecycle/API tests; new tests
for edge-triggering, unchanged ready handle, new handle, periodic fallback,
foreign owner/scope, activation retirement, permission revocation, cap and
cancellation, contention fallback. Verify all affected WASM components
build, actual browser 20-turn control identical provider/fixture, p95
preHTTP/paint, whole-tree CPU/RSS and runtime trace; reject the candidate
if timing or CPU tradeoff is adverse. Final integrated full browser fault
and 200-turn regression only after measured candidate acceptance.

Alternative considered: lower all periodic intervals to2ms. Rejected as
it weakens the existing10ms budget and multiplies idle guest callbacks;
it does not distinguish useful work from polling. Direct transport route
would not remove measured owner/caller scheduling waits and would add
routing/ACL complexity. This proposed additive mechanism instead removes
avoidable wait with the same permissions and bounded existing work.

## Measured implementation decision

Frozen49 matched 20+20 browser controls pass: p95 send→public HTTP
1611→1279ms, median1377→1028ms; owner wait6.242→2.425ms, caller
wait5.843→2.520ms median. Core tree lower-bound CPU53→55 seconds over
72→64s, RSS275624→276964KiB p95. Keep optional pump, unchanged periodic
mode, no new threads. 500ms target is not yet reached. Raw evidence
`target/test-evidence/product-recovery/iteration-49-pump-{before,after}`.

## Native event-loop wake refinement

After frozen50–53, measured median directed owner/caller scheduling still
~2.3ms each, while broker transit is ~0.27ms. `run_until_interrupt`
currently sleeps until the earliest periodic due time (or interrupt),
so work becoming ready immediately after a sweep cannot wake the Host.
User's approved generic Core scope permits a native wake hint: expose a
cloneable coalescing signal (capacity one, no payload) owned by the Engine.
The existing transport's queued incoming and terminal-ready outgoing
transitions notify this signal without blocking. The native CLI uses it
instead of an interrupt-only sleep; Ctrl+C sets a separate atomic stop
flag and also signals the same wake. No guest API change, thread, direct
route, new resource permission or delivery guarantee. Old periodic tasks
still do not run early; exact readiness/activation checks remain in the
cooperative pump. A redundant wake can cause one empty sweep, never an
unbounded spin. Timeout fallback remains unchanged. Native tests cover
coalescence, lost-wake race and real transport readiness; compare the same
frozen Kit on old/new Core sequentially, including CPU/RSS and p95. Retain
only for meaningful latency/resource improvement.

**Native wake result:** same frozen53 Kit, old/new Core sequential
controls: median937→842.5ms, p951059→1063ms, CPU52→55s and RSS276024→286076KiB.
Both budget gates pass, but reject extra native wake mechanism: no p95
improvement and more resource/state cost. Retain the earlier cooperative
transport-ready pump. The native experiment was removed before the requested local installation; Engine and Host tests passed on the resulting source. Recorded evidence `iteration-54-wake-{before,after}`.
