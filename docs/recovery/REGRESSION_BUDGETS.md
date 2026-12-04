# Recovery fixture regression budgets (interim, not completion)

Measured on the current desktop, debug Core/WASM stock Kit, isolated
headless Chromium, deterministic loopback provider. Same fixture and
host class required; do not treat these as universal device guarantees.
The product objective's pre-HTTP 500ms engineering target remains unmet;
these guards prevent backsliding while the next optimization is measured.

| Metric | Measured latest full iteration24 (warmup 3 excluded) | Interim limit |
|---|---:|---:|
| p95 send → first public HTTP | 2414 ms | 2600 ms |
| p95 provider first chunk → painted text | 248 ms | 250 ms |
| p95 send → ready (mock provider has 200ms +1500ms delays) | 5206 ms | 5500 ms |
| Ordinary public requests per action | exactly 1 | exactly 1 |
| Ordinary paid direction requests | 0 | 0 |
| Automatic analysis requests across 200 turns | 50 | 51 (ceil(turns/4)+1) |
| Browser/resource errors | 0 | 0 |

Full fault/reload/Stop/200-turn assertions must pass independently; a
budget check cannot replace them. 500ms is still the architecture target.
`python scripts/check-recovery-budgets.py PATH/results.json --ordinary-count 200`
reads raw observed HTTP/paint/terminal timestamps and counts (not synthetic
token estimates); exit1 for limit failures. Default warmup3, 20-turn
controls also supported. On an earlier stressed iteration17 it rejects
6166ms/399ms/10131ms, not a tautological success condition.

Actual local Qwen3.5 4B pinned digest paired scene budgets (same fixture,
model options, memory disabled for comparability):

| Scene | Latest iteration33 actual tokens/calls | Interim total token / call cap |
|---|---:|---:|
| Single | 729 / 1 | 800 / 1 |
| Group | 2340 / 3 | 2600 / 3 |
| Continuity | 3680 / 5 | 4100 / 5 |

`python scripts/check-recovery-budgets.py PATH/results.json --scene continuity`
requires actual native usage receipts, not fabricated or mock counts.
Narrative test and independent ratings separately required, including exact
key attribution, direct handoff, player hold and independent actors. These
limits do **not** assert token parity with native ST, which remains cheaper
in group and continuity, and do not supersede the further efficiency goal.

Evidence: `iteration-24-final-long/budgets.json`,
`iteration-17-long-final/budgets.json`,
`iteration-33-paired-{single,group,continuity}/budgets.json`;
all under `target/test-evidence/product-recovery/`.

Discovery (new product capability) is accounted for separately rather than
hidden inside public narration or psychology. Ordinary single-actor
200-turn fixture: at most ceil(turns/4)+1 joint automatic discovery
requests; never one paid request per contributed owner. The existing
public-call and psychology limits remain unchanged. The actual initial
frozen40 local discovery sample consumed 394 input + 87 output = 481
tokens for both entities in one request. Its overall browser run failed
only the test's malformed toggle selector after substantive native
lifecycle checks; this is a usage observation, not final acceptance.
The new exact synthetic real-discovery guard is
`--scene discovery`: one real discovery call, total <=800 and output
<=512 tokens, plus independent complete browser lifecycle acceptance.
