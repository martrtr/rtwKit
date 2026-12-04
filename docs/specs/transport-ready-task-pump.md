# Proposed transport-ready task pump (approval pending)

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
