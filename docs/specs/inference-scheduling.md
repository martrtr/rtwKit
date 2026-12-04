# Interactive and background inference admission

## Evidence and goal

Frozen52 actual local group with stock automatic observers (`iteration-52-real-defaults/journey-BKDv2A`, exit0) has six public outputs, one joint discovery, three private analyses. Public turn 4 takes 148.273s; its first provider content takes 77.135s while an analysis is active, and its second public response overlaps two analyses. The actual four-turn fixture needs 5546 public, 543 discovery and 5582 psychology tokens. The system should not start a stack of noncritical model requests while the user is waiting for actors.

## Contract

The selected generic `rintawa.inference.text@2` provider may additionally advertise `generate-background` in its existing `rintawa.execution-call@1` descriptor. It uses exactly the existing inference input/result and operation lifecycle; permission must explicitly name the operation. `generate` remains interactive. Automatic observers that require background scheduling use `generate-background`; no silent fallback to interactive, package-name tests, foreign storage or new Core scheduling contract. Manual analysis and ordinary narration/direction keep their interactive capability. A compatible background provider can implement its own admission policy.

Stock provider admission is per active provider instance and saved connection. Before key access or HTTP admission, background generation returns an exact no-operation `background-deferred`, `not-started`, null receipt when another generation for the connection is active, or while a short foreground quiet gap is reserved (one eighth of the last observed interactive HTTP duration, bounded 250ms–2s). Fast services do not acquire the slow service’s grace period. At most one background generation is admitted concurrently per connection. Reserve the last shared operation slot from background admission. Never delay admission of an interactive generation because of this gate. A previously admitted external request is not preempted or replayed: interactive can still wait at the upstream service behind at most one background request from this instance. No account-wide quota or cross-World claim.

To avoid starvation while a person is actively playing, once a waiting connection has deferred for six times the last observed interactive request duration (bounded 8–120s), background may enter the next idle gap even before the adaptive quiet grace expires. It still cannot begin during another generation. A waiting window does not block interactive requests. Bound the bookkeeping to the saved connection catalog scale; reset it on activation stop. Use monotonic time; no secrets or prose in scheduler state.

Shared background guest helper retries only an exact terminal no-admission `background-deferred` or `provider-cooldown` response, with a finite 0.5s/1s backoff inside its existing operation budget. It retains the same prepared input and logical call identity and never repeats an ambiguous admission or paid request. Cancellation before admission stops immediately. Expiry is an explicit failure, not an automatic replay or claimed successful observation. The observer's existing durable intent/cursor and source validation remain authoritative. Normal interactive requests and existing providers' interactive behavior are unchanged.

## Acceptance / limitations

Native admission tests cover active requests, quiet gap, fairness for fast/slow providers, other connections, bounded retention. Browser actual group with all stock background features: exact independent actors, public/analysis/discovery usage receipts and measured overlaps/latency before and after. Deterministic 200-turn and long-range recall fixtures must still pass; automatic background work must not be silently dropped to meet latency. Separate 429 no-admission control and overlap/discovery third-provider control remain. A single upstream local model is not preemptible without potentially losing paid or uncertain work; if one already admitted background request still harms user latency, investigate explicitly selected separate background model or provider scheduling, not unsafe replay or package-name coupling.

## Measured candidate

Both actual browser runs exit0 (`iteration-52/53-real-defaults`), all six
public outputs identical text/actor and 5546 public tokens, all stock
background calls completed with usage. Last turn first visible
78.464→15.802s, ready148.273→35.827s; no public/background HTTP overlaps
in candidate. Full long-window memory and fault/regression still required.
