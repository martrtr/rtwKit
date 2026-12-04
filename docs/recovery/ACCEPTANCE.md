# Product recovery acceptance audit — frozen46 / provider-only frozen47

Authoritative objective: [PRODUCT_RECOVERY.md](../../PRODUCT_RECOVERY.md)
and the [execution acceptance specification](../specs/product-recovery-execution.md).
This is an incomplete acceptance checkpoint. Evidence paths are relative to
`target/test-evidence/product-recovery/`; raw histories are in [STATUS.md](STATUS.md).
No user World was modified by these tests.

| Requirement | Authoritative evidence | Assessment |
|---|---|---|
| Primary clean provider, import, start, stream, resume | `iteration-46-long/journey-rAK7z4`; exact private PNG import-only `iteration-46-mushoku/journey-dy16l8` | Passed on isolated new Worlds; exact card with cover/portrait, no private inference. |
| 200 turns, history, fault, cancellation, reload | `iteration-46-long` exit0, all 401 messages exact order after reload/pagination; 429/503/malformed/interruption, Stop/Regenerate, early Stop, double Send | Passed. Latest provider-only change separately checked below. |
| Provider rate-limit handling | `iteration-47-cooldown/{before/journey-NEov95,after/journey-tjRyUU}` exits1/0, native17 and WASM checks | Repeated external request reproduced; cooldown rejects unstarted invocation, one explicit continuation after expiry. Per-World instance, not account-wide. |
| Single/group narrative and player control | `iteration-46-paired-{single,group,continuity}` all exit0; actual 1/3/5 public model calls; hold no call/publication; exact handoff and attribution | Fixture structural checks pass; blind reviewer flags a weak single answer and pronouns. |
| Automatic private psychology and long-range recall | `iteration-43-group-mock/journey-3YGDGs`; `iteration-45-memory-stress/journey-RJhXpz` exit0, fact turn36, absent recent8/cognition/public window, exact real correct answer turn61 | Passed designated fixture; retrieval is bounded (not infinite); authored state and data isolated. |
| Discover temporary NPC/location, replaceable providers | `iteration-41-discovery-real/journey-vFBT9c` and `iteration-41-third-contributor/journey-bCXHKZ` exit0; real 505 tokens, third independent Relic and generic Scene membership | Sequential lifecycle passes, **critical overlap failure remains** in `iteration-41-discovery-overlap/journey-R7OjnZ`: completed foreground HTTP reply discarded when background adds scene member. |
| Responsive startup / reconnect | `iteration-46-startup/journey-0ApukK/startup-timing.json`: cold35.944s, Home298ms while preparing, reconnect799ms, warm1772/1753ms, second Host2432ms, zero shell errors | Responsive UI and warm start pass; cold compilation remains slow. |
| Frontend actual UX | draft isolation before/after `draft-isolation-control` exits1/0; Memory author/edit/suppress in stress; `iteration-46/visual-{before,after}` exits1/0 for clipped archive; earlier Character inline, scene narrow, error and streaming screenshots | Important states tested; unsent draft isolation is panel-local, not durability across panel destruction. |
| Token/call/CPU/latency evidence | `iteration-44-control-{before,after}` sequential matched 20+20, public bytes median7229.5→4952.5, p95 preHTTP1710→1566ms, both guards; linked Core traces/CPU/RSS/WorldData; `iteration-46-long/budgets.json` p95 preHTTP1762, paint214, ready4291, 50 Memory + 50 discovery | Interim budget passes, 500ms target fails. Provider token receipts not inferred from bytes; native cached-input counters unavailable. |
| Matched real comparative cost and quality | [paired benchmark](paired-benchmark.md), current frozen46 actual total 6763 vs native ST4784 and headless SoW89115; current independent blind review `quality-blind-final-46/review-reconciled.json`, prior review33 | Rintawa 92.4% cheaper than measured SoW headless; ST combined cost gate fails (+41.4%). Native SoW GUI/default-memory parity missing due dependency/platform limitations. Full matched default-feature comparison incomplete. Current means Rtw equal/higher on all six dimensions, but single semantic concern remains; one reviewer and small sample. |
| Architecture and user data | exact owner contracts, generic discovery contributors, Core immutable code cache/background prep, no migration/compat reader, local launcher `~/.local/bin/rintawa` symlink to complete Kit build/sync script | Existing retired Worlds not silently migrated. Future AI state/automations isolation [specified separately](../specs/ai-world-state-and-automations.md), not implemented. |

## Outstanding architectural decisions

1. [Discovery foreground consistency](../specs/discovery-contributors.md):
   explicit user approval requested for a short generic Execution maintenance
   lease around owner writes. The known overlap regression must pass unchanged;
   no weakening of publication guards, no locking during model analysis, no
   direct foreign storage access.
2. [Transport-ready task pump](../specs/transport-ready-task-pump.md):
   explicit user approval requested for the additive Core SDK operation. Current
   measured owner/caller periodic scheduling dominates broker transit; private
   optimizations improved latency but cannot establish 500ms. Candidate must be
   measured and rejected if CPU/isolation trade-offs are adverse.
3. Public prompt variants that removed default narrator context or compacted
   the structured transcript were rejected after real same-request replays:
   wrong source attribution, handoff, or actor agency despite fewer tokens.
   Do not meet the cost target by weakening the quality gate.

The current full 200-turn artifact is frozen46. Frozen47 changes only
`ai-provider.rtw` and the embedding `TextRoleplay.rtw` (artifact digest
comparison), and the cooldown browser control passes. Broader latest fault
regression also passed (`iteration-47-fault-recovery/journey-Vm7oqe`). Do not claim full completion while the observed
concurrent scene mutation can lose replies.
