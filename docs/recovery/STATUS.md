# Product recovery progress

The goal and full acceptance requirements are in [PRODUCT_RECOVERY.md](../../PRODUCT_RECOVERY.md).

## Recovery checkpoint

Before edits: `target/recovery-checkpoints/2026-12-02-before-recovery/` contains
complete tracked and nonignored untracked working source archives for rtwKit and
Core, HEAD-relative binary patches, Git status, HEAD identifiers and SHA-256.
No user World, credential store, or ignored build directory is included or changed.
The archives are snapshots, not a destructive reset or Git branch rewrite.
The user's existing no-migration requirement remains in effect for retired internal
experimental data; existing user data must not be silently transformed or deleted.

## Initial facts and priority backlog

1. Critical: normal play consumes too many requests; route-before-every-message,
   repeated cast/history/memory data, common model limits and background contention.
2. Critical: primary journey needs actual visible controls covered end to end,
   including provider configuration, import, start, generation, recovery, restart.
   Earlier API-first tests missed the ambiguous PNG cover picker.
3. High: narrative quality (agency, continuity and natural pauses) and latency
   must be evaluated on same-model paired scenarios, not mock replies alone.
4. High: bounded long play (200 turns), fault injection, browser screenshots,
   resource measurement, explicit regression budgets, and current catalog/install.

Initial archived real-provider run: `target/test-evidence/soul-transfer/psychology-roleplay-176xsT/execution.json`.
Reproduce its summary with `python3 scripts/measure-roleplay.py <execution.json>`.
[Raw-derived baseline](initial-provider-baseline.json) totals 40 requests, 75,163
input and 6,241 output tokens; 12 public replies total 465 output tokens. The
15 manual psychology requests deliberately exceed normal automatic cadence.
This run establishes the prior implementation's cost and provider delay, not
current browser overhead or an equivalent SoW measurement. The same scenario
must be replayed for a valid comparison. No paid provider budget is authorized
by this goal's instructions; use loopback Ollama for real model measurements.

Current work: measured browser journey baseline and architecture review in
progress. All final acceptance criteria remain open until verified in context.

Initial implementation: explicit leading positive vocatives choose the current
unique eligible actor without a model call. Inference completion usage is carried
in generic receipts; provider completion logs expose model, reported usage and
provider-side first-content/elapsed time without prompt or credential logging.
Missing usage/cache values are null, never guessed. These logs do not measure
UI paint or time before provider admission. Compact-context and automatic
scheduling changes are being developed independently; product baseline is frozen.

Browser baseline frozen at `target/test-evidence/product-recovery/baseline/kit`.
Visible single-character workflow measured initial paint at 4012/3849/4036 ms,
whole turn 8173/7996/8245 ms, despite mock first content after 200 ms. This
establishes significant internal overhead; further phase timings are required.
Root reviewed normal/loading screenshots: small prose, repeated history action
chrome, and a generic preparing status. Chat now locks Send synchronously before
owner reads, prevents overlapping generation admission and provides immediate
busy feedback, with readable prose and meaningful provider interruption/5xx
messages. Pending browser verification, not yet a demonstrated speed gain.

## Iteration 1 evidence

- Compact direction: archived 13 model request projections 127,890 -> 61,586
  serialized message bytes (-51.8%); actual provider token measurement pending.
  See `target/test-evidence/product-recovery-compact/` for source harness/logs.
- Direction/Policy/Character checks 56 tests; Memory 43; usage/provider 36;
  targeted WASM checks/typecheck passed. Automatic scheduling now checks threshold
  before claim, one automatic worker, bounded short-window observation.
- Browser baseline `baseline/journey-Hest5X` normal/failure evidence; apparent
  Regenerate failure was an ambiguous fixture selector, confirmed by scoped
  success `baseline/journey-rUSVOj`. Invalid UI regenerate options removed.
- Browser iteration `iteration-1/journey-8J4wMV/results.json`: 11 assertions,
  exit 0, no browser errors. Send double-click produces one operation; early Stop
  before admission produces zero HTTP requests. Normal request bytes fell from
  4646/4937/5228 to 3661/3952/4243. Synthetic usage is not model token usage.
  Time from Send to first HTTP 3503/3600/3688ms vs 3655/3505/3650ms; first
  visible text 3843/3917/4155ms vs 4012/3849/4036ms. No meaningful improvement
  in internal latency yet. Stop returns UI but blocking HTTP worker remains
  connected ~39.5s (baseline 32.7s, until fixture cleanup). Source Core's
  blocking response.read only observes cancellation between reads; diagnosis
  and remedy under architectural review.
- First build failed due concurrent fixture edit/source fingerprint; preserved
  `iteration-1/build.log`, stable second build succeeded.

Next: CDP bridge timings and per-stage core/policy diagnosis; reduce internal
critical path; actual paired SoW benchmark preparation; real-provider quality and
usage measurements; 200-turn visible browser acceptance. No claim of SoW parity
or goal completion. No paid provider calls made.

## Iteration 2 in progress

One-turn passive trace: `iteration-1-trace/journey-aBZEpk/results.json`:
Send -> append begin 194ms -> append commit 348ms -> execution ACK 611ms ->
first HTTP 3609ms -> provider first chunk 3809ms -> painted prefix 3963ms ->
last provider chunk ~5310ms -> saving 6715ms -> receipt 6828ms -> composer
ready 7961ms. 281 bridge operations, 71 execution status polls, 12 actor reads.
This is one deterministic fixture, not a latency percentile. Astra confirmed
per-call Describe + serial read barriers and uncancellable blocking HTTP read.
Chat artwork/profile observation now tracks the stable distinct actor set and
invalidates on Character changes. The foreground Send no longer waits for
secondary list/thread refresh after confirmed append. Image references share a
live per-channel read/object URL; unit checks verify sharing and isolation.
Execution descriptor memo/revalidation batching and Core cancellable HTTP are
in progress. SoW actual-reference headless diagnostic uses isolated local Ollama
without paid credentials (not yet an equivalent full-app quality comparison).

Core cancellation patch targeted checks: 29 HTTP tests including actual silent
loopback cancellation before headers and mid-body on close/revoke/drop, plus 7
destination-policy checks, passed. Logs/patch in `http-cancel/`. Integrated
browser cancellation latency still unverified. Shared image loader also covers
final unmount during pending reader acquisition. Long browser fixture now
checks the full 401-message history through visible pagination after reload,
with progress checkpoints every 10 completed normal turns; execution pending.

Iteration 2 build: 83 execution/contract/policy native tests and WASM check
passed (`iteration-2/checks/`). Full bridge suite 76 tests passed. Rebuilt
Core debug binary successfully (`iteration-2/core-build.log`); first kit
build interrupted by SIGTERM, second completed (`build-attempt1.log`,
`build.log`), frozen kit and Core hashes in `iteration-2/artifact-sha256.txt`.
Integrated browser journey started using frozen artifacts, trace and race checks.
Local SoW comparison was still in progress during build; any resource contention
must be noted for timing comparisons. Official SillyTavern documentation confirms
rule-based speaker activation and active-card-only default composition (see
`paired-benchmark.md`); actual SillyTavern token numbers remain unmeasured.

SoW local headless group diagnostic completed exit 0: 2 player turns, 10
requests, 28,788 real Ollama tokens (25,949 input + 2,839 output), six
public beats. Two actor replies on second turn are exact duplicates and Kor
repeats Kaya identity; narrator invents sibling relationship. Not a matched
native comparison. Raw `sow-diagnostic/report.json`, `summary.json`,
`transcript.txt`; CPU-only 4B, first public content 139/197s, build overlap.

Iteration 2 integrated run **FAILED** in first ordinary turn: no POST,
`unavailable` at 2.44s (`iteration-2/journey-W5e9fj/results.json`), prior
user append committed. Trace tied failure to concurrent six-call preflight
batch; repeated Character aliases collide on owner admission. Scoped scheduling
fix in progress; differential old kit/new Core journey started to isolate
transport. Browser observation now fails promptly on terminal notice before
first preview rather than waiting for the full streaming timeout.

Differential browser test with iteration-1 kit + new Core passed one normal
streamed turn (4.036s first visible, 8.112s ready), ruling out new HTTP transport
as a sufficient cause of the iteration-2 pre-inference failure. Evidence
`iteration-2-core-isolation/journey-q4W2Ku/results.json`. Independent cancellation
journey started. Runner scheduling now prevents overlapping same-activation
call lifecycles even across aliases; before-fix regression fails, 84 targeted
tests and WASM pass after fix. Root cause remains provisional until integrated
retest (`iteration-2-fix/checks/`).

Independent integrated cancellation check passed using prior known-good kit
with new Core: `iteration-2-core-isolation/journey-A2NJeR/results.json`.
Stop -> actual HTTP disconnect 79ms (server did not finish the response),
Stop -> composer ready 1954ms; preserved prefix, regenerated and reloaded.
This verifies cancellation transport separately from the failed runner update.
Runner owner-serialization fix kit build finished, hashes frozen in
`iteration-2-fix/artifact-sha256.txt`; full repeat in progress.

Owner-serialized kit integration reached 3 ordinary turns, 4 fault recoveries,
Stop/regeneration/reload and double Send. First HTTP 2782/2865/2864ms, first
visible 3220/3246/3178ms, ready 6456/6547/6585ms, versus old ~3.5s/~4s/~8s.
Still not near the 500ms target. Run exit 1 at early Stop: committed user message
not visible when composer re-enabled, zero generation for that turn (see
`iteration-2-fix/journey-WmIulT/results.json`). Source deferred secondary
refresh on Send, but early-stop return bypassed terminal transcript reconciliation.
Now awaits thread refresh before returning from pre-admission Stop (and in
no-AI append path). Typecheck passed; targeted browser reproduction pending.

Chat early Stop fix passed targeted browser regression exit 0
`iteration-2-chat-fix/journey-NVdEW8/results.json`: one visible normal turn,
Stop/Regenerate/reload, double Send, early Stop and Continue all passed.
200-turn reliability test started on that frozen kit, process/session 2026
(`iteration-2-long/journey-fk20jC`, log `iteration-2-long/browser-run.log`).
Do not duplicate the running job; poll its live handle and inspect progress.
Paired group diagnostic attempted once with same model digest but stopped before
any request on old owner-RPC activation timeout. Artifact
`rintawa-matched-diagnostic/execution-roleplay-tmjSqs/execution.json`;
fixture must use current proven UI activation, not retry the stale RPC path.

Next UX refinement (source/typecheck only, not in frozen long-run artifacts):
transcript follows streaming only when reader is near the bottom; sending or
selecting a conversation resumes following; load older no longer explicitly
jumps to bottom. Streaming phase says Writing reply rather than Waiting after
content starts. Removed obsolete Participants instructions from generic Scenes
selection UI. Optional `RTWKIT_RECOVERY_SCROLL=1` fixture asserts scrolling up
while live generation does not jump back upon commit; run on next rebuilt kit
with enough turns for scroll overflow. Actual UI verification pending.

200-turn attempt **FAILED at turn 4** after three streamed turns. No fourth
POST; user append visible, terminal `deadline-exhausted` after ~3s despite
900s profile limit (`iteration-2-long/journey-fk20jC/results.json`, host log).
Root-cause candidate: Narrator context task and parent task both substituted
`u64::MAX` for unavailable Core monotonic timestamps. Core clock can return
Unavailable on execution-context metadata contention; the sentinel causes
immediate false expiry and terminal-receipt eviction. Removed both substitutions,
pass one valid task timestamp to context, retry next tick without mutation if
clock unavailable. Found same upload-expiry bug in Package Manager and removed
its sentinel. Correct WASM check for Narrator + Package Manager extension passed
(`/tmp/recovery-clock-wasm.log`). No remaining `monotonic_millis().unwrap_or
(u64::MAX)` in packages/crates. Needs integrated repeat, not claimed fixed yet.

Iteration 3 full kit build passed (`iteration-3/build.log`), artifact hashes
frozen. Native Narrator + Package Manager extension tests 7 passed; WASM and
UI typecheck passed. Second 200-turn browser run started using this kit with
scroll and race checks enabled (session 26128, `iteration-3/browser-run.log`).
Do not start duplicate long run; poll live session. Paired fixture now being
validated through current actual UI using mock only; real comparison must wait
for successful setup and use the new frozen kit. Separate read-only Core review
investigates metadata lock contention; no new Core modifications authorized
until reviewed.

Core review identified reader-reader contention in global ExecutionContexts
metadata Mutex. Narrow internal change planned: shared-read/exclusive-write
view, unchanged lifecycle Mutex/lock order, nonblocking fail-closed on writes.
No guarantee all unavailable errors disappear; actual long run will determine
remaining defects. See execution-time-budget spec amendment.

Iteration 3 passed former failure at turn 4 and crossed 48 ordinary streamed
turns, still live (session 26128). Long reliability timing overlaps model
diagnostic and builds, so not a clean latency benchmark. Frozen old Core binary
preserved as iteration-3/core-binary before rebuilding.

Matched native UI group diagnostic: setup-only mock passed; actual local 4B
turn 1 published distinct Kaya and Kor replies, but the third direction selected
player's historical numeric speaker index 4 (eligible candidates 1–3). Run
failed safely with subject-not-eligible, 3904 input +126 output =4030 actual
tokens, 5 requests, 2 public beats. SoW first turn 12099 tokens and 3 beats,
completed; comparison not matched, no token gate claim. No model calls after
failure. Raw rintawa-paired-ui-real/journey-QREndW, docs/recovery/paired-benchmark.md.
Fixed projection so noneligible history speakers (including player) have
nonnumeric IDs, prompt explicitly says return end for player; strict eligible
index validation unchanged. Native tests pass; actual retest required.

Iteration 4 pending: Core metadata RwLock 51 targeted tests pass
(metadata-lock/); generic inference request schema @3 required nullable output
cap (direction 256, prose/memory configured), selection schema @2 explicit
continueAfterReply false for sole actor to skip redundant successor capture,
and conservative explicit player-hold commands return no publication.
Targeted native tests, template and WASM checks passed for cap/namespace;
final combined checks/build and browser/real tests pending.

Iteration 3 long run terminal exit 1: 71 ordinary turns passed, turn 72
unavailable before POST during overlapping benchmark/build activity;
iteration-3/journey-2t5tro/results.json plus host log. New RwLock Core not
used there. False deadline did not recur. Do not claim 200 gate passed.
Iteration 4 Core+kit build passed and new native checks 127 tests passed;
iteration-4-browser/journey-CZCCQb actual one-actor turn/explicit hold/new
player action passed, no browser errors. Turn1 first HTTP 3158ms under
concurrent load, ready 6205ms (one director decision, no successor capture).
Trace exposes remaining internal stages: source/candidates/scenes/direction
~1.5s, output context ~0.9s, validation ~0.7s. Real paired iteration4
completed both turns, 6 beats, no terminal error; raw analysis pending.

Next output prompt compaction: canonical speaker anchors once, short history
aliases, semantic Memory text with full capture fingerprint retained. Tests
44 Memory +48 policy and targeted WASM passed. Explicit player-posture guard
addresses observed narrator agency violation; authored single-character style
no longer forced into group-dialogue brevity. Actual integrated verification
pending; no new World persistence contract changes.

Iteration4 paired real native browser diagnostic completed exit 0: 2 actions,
6 beats, 12 calls, 11948 input +297 output=12245 actual local tokens vs SoW
25949+2839=28788 (57.46% lower with equal raw beat count). First visible
36.834/32.641s, terminal 106.965/114.039s, timing contention caveat. Rintawa
turn2 Kaya repeated quoted sentence in consecutive outputs and Kor repeated
her first-turn answer verbatim; narrator invented player standing posture.
No quality parity or useful-beat gate claim. Evidence rintawa-paired-ui-iteration4
summary.json, journey-mi430S/results.json and transcript.txt.

Iteration5 compact output kit built/frozen; new 200-turn real browser run
session 36962, journey-anp6z9, reached 21 ordinary turns. Do not duplicate.
Iteration6 source repetition fixes: exclude just-published actor from immediate
next stock direction candidates, preserving true owner IDs and new-turn
eligibility; group public history one historical data message, exact ownReply
flag, no previous live assistant completions; singleton keeps authored style.
Native direction10/policy49 and WASM checks passed; real matched retest pending.

Iteration6 actual matched group diagnostic exit 0, both turns and 6 raw beats:
11302 input +379 output=11681 actual tokens, 59.42% lower than SoW 28788.
No successive same-speaker, no invented player posture. Kor nevertheless
repeated exact own line and borrowed Kaya viewpoint; narrator repeated a
sentence, Kaya confused who leaves in repair. Quality gate still open.
Raw rintawa-paired-ui-iteration6/summary.json, journey-hGOxHh/results.json,
transcript.txt. Iteration7 removes unselected roster traits from output,
makes selected identity vs other roles explicit, preserves selected persona
and independent extension facts. Native policy/Character/provider checked.
Provider failures/cancellation now retain reported usage when available
(no completion claim); new parser and Stop tests, WASM checked. Core opt-in
timing patch implemented by reviewer/implementer; raw guide/patch/test in
core-timing/, no app rebuild yet. Browser supports opt-in trace env and
live process-tree RSS/CPU samples (shared pages double-counted).
Synthetic PNG V2/V3 fixture generator produces ~1.77MB deterministic art,
metadata and CRCs; actual V3 import/cover/portrait test started session 10506
on iteration6 frozen kit. Iteration5 long run passed previous turn72 failure,
now 87 turns; still active session 36962.

Core trace/control completed, actual matched 157 directed successful queries
and 487 sweeps in two pre-HTTP windows. broker ingress median/p95
0.414/0.670ms, owner wait 11.712/20.733ms, caller wait 10.381/22.254ms.
Sweep median8.518ms, stale relative return delay 2.227/8.214ms,
task due-lateness6.922/17.017ms. 714 negative broker replies across 102
directed queries (same point non-target declarations respond with errors);
not a measured material latency bottleneck, no transport rewrite.
Untraced HTTP 2848/2877ms vs traced3041/3023ms; trace perturbation and
concurrent long test caveat. Raw core-timing/{control,traced}/journey-*,
summary.json; reproducible analyzer scripts/measure-core-timing.py.
Next scoped scheduling fixes: absolute due instants and bounded runner
same-tick local progress. See spec amendment. Iteration5 long still live,
over 120 turns; PNG V3 ~1.77MB import, opening, world cover and actor portrait
passed real browser (png-v3-compat/journey-se8yJe).

Iteration5 200-turn browser run **PASSED exit0**, 14 assertions, no Chromium
or resource errors: 200 streamed ordinary turns, no duplicate previews;
scroll preservation during live stream; all 401 opening/user/reply messages
after actual reload and UI pagination; explicit hold and new input; 4 provider
fault recoveries; Stop/Regenerate/reload; double Send and early Stop.
Raw iteration-5/journey-anp6z9/results.json and summary.json. Ordinary
200 public POST +50 automatic analysis POST, zero paid direction; foreground
HTTP median3817/p95 5978ms, provider chunk200ms, paint194/p95 329ms, ready
7031/p95 10036ms (mixed load). Host warnings include 277 transient unavailable
deferrals, 23 automatic source-changed failures; not user-visible failure but
remaining reliability/efficiency investigation. Output request bytes plateau
9801 vs iteration3 ~13182. Synthetic usage is not actual tokenizer counts.

Iteration7 completed paired real group, 11265 tokens (10846+419), 60.87%
less than reference 28788, 6 raw beats, 12 requests, no exact full duplicate,
motives improved; still invented context and another actor action. Blinded
reviewer A=current B=reference scored relevance3/2, voice4/1, continuity2/1,
reciprocity3/1, player agency5/5, memory N/A. Raw quality-blind-1/anonymous,
mapping-private,reviewer JSON. This is one scenario and one independent
reviewer, not full quality gate.

Core absolute wake 7 tests, runner bounded microsteps 90 native+WASM,
old read callback count9→5. Source stable; final integrated build pending.
New optional descriptive focus in existing direction choice, bounded strict
validation and native tests; actual quality verification pending.

Iteration8 Core + full kit build completed, hashes frozen iteration-8/kit and
artifact-sha256.txt. Includes absolute wake, bounded runner microsteps,
brief direction focus and iteration7 quality/usage fixes. Clean short browser
benchmark active session 68402, iteration-8/browser-run.log, no concurrent
Ollama/long test. Do not duplicate; measure actual first HTTP/paint then
run traced equivalent and latest fault/group default psychology/PNG V2 tests.

Iteration8 clean short browser exit0: foreground HTTP 2228/2172/2239ms,
first visible 2566/2573/2512ms, ready 5015/4956/5074ms, explicit hold/resume
passed; raw iteration-8/journey-3xSoCF. ~39% pre-HTTP reduction from original
3.6s, still target unmet. Full latest PNG V2 + fault/race suite exit0
iteration-8-faults/journey-MnaU5T, imported cover/portrait and all recovery.
Group defaults fixture under simultaneous browser load failed during World
creation before POST: actual durable World directory but unavailable shell
response; create dialog left open. Raw iteration-8-group-defaults/journey-Hdzh9J.
Identified lost-ack defect, not group behavior. Core now accepts exact caller
UUID on reviewed creation request; 19 tests passed, no overwrite/collision.
Shell exact-ID reconcile helper, synchronous admission lock and pending review
UI, unit/type checks passed; actual dropped-success-ack fixture prepared.
New schema requires matching Core+kit, no migrations/legacy reader.

Hybrid memory probe first attempt failed at fixture selection (screenshot
shows Ada conversation and Choose character, zero POST). Fixed fixture to
select Ada explicitly. Corrected probe active session 74367 on frozen
iteration8, one real extraction and recall only, synthetic 20 filler turns;
verify actual recollection in Memory UI and absence from public history.
Parallel output-context collection narrow packing review/implementation in
progress; no contract change, required validation remains.

Iteration9 matching Core+kit built. Dropped reviewed creation acknowledgement
reconciled by exact UUID in browser; six group turns each produced two
distinct NPC beats. Group fixture then timed out because its fake provider
parsed the Memory JSON plus trailing instruction as standalone JSON:
24 analysis requests failed inside the fixture with SyntaxError. Corrected
fixture to parse JSON prefix; not evidence of missing NPC enrollment.
Raw iteration-9-group-defaults/journey-UwE37f. Context collection packs
independent output requests when their declared bounds fit (95 native
tests + WASM); measured actual latency not yet available.

Real memory extraction (iteration-8-memory-real-2/journey-0B8DQa) generated
valid recollections but omitted the copper key location despite citing the
source containing it. The new Memory implementation retains a bounded exact
excerpt from cited captured messages, prioritizing player evidence, within
existing body limits and without additional inference. 45 native tests and
WASM pass. Actual long recall remains pending. Iteration10 build started,
session 2747; verify exit and freeze artifacts before browser tests.

Iteration10 first build correctly rejected changed source (STATUS edited
during build); no artifact admitted. Stable retry exit0, frozen complete
kit and Core hashes in iteration-10. Corrected group mock test exit0
iteration-10-group-defaults/journey-GdxP0B: exact dropped acknowledgement
reconciled, 6 group turns/12 distinct NPC beats, both newly created NPCs
issued private automatic psychology requests with default settings.
Real hybrid memory probe active session 58712, iteration-10-memory-real.

Iteration10 real extraction terminal exit1 at inspector assertion, but
actual provider returned correct key location (1119 input, 467 output,
60.2s CPU). Read-only isolated SQLite confirms two active recollections,
including exact source quote, plus cognition containing the key location.
Screenshot shows empty personal list with Load more: first eight entries
are source observations and UI filtered them only after paging. Fixed
owner page view active-recollections (filter before limit; <=8 matches,
<=64 scanned, correct cursor), separate advanced source list on demand,
and refresh report advances only after successful reload. Native Memory
46 tests pass, typecheck, wasm32-unknown-unknown and bridge pass; original
wasip2 invocation was wrong target (not installed). Spec/README updated.
Build iteration11 and repeat real 20-filler recall; no claim of successful
recall until final actual reply.

Iteration11 matching kit built exit0 and frozen. Real memory probe exit0,
iteration-11-memory-real/journey-CvjrS5: 1119+467 native extraction tokens,
60.0s; actual extracted memory visible immediately; 20 filler turns then
real recall 2535+14 native tokens, 37.73s (36.45s prompt evaluation).
Original fact absent from public history, present only in Narrative data;
committed reply exactly "The copper key is inside the blue cup on the
windowsill." Browser errors zero. Hybrid filler usage synthetic; native
cache counts unknown. Separate memory screenshots archived.

Iteration11 clean short control exit0 (journey-lnR0jr): baseline vs now,
median send→HTTP 3650→2196ms (-39.8%); p95 3655→2198; median first paint
4012→2511; p95 provider chunk→paint 185→173ms; median ready 8173→4999ms.
Three turns only, no release p95 claim. Parent CPU delta 13s/22s vs 8s/12s
and RSS 304→312MiB approximately (KiB evidence; parent only), not full
tree comparable CPU. Reproducible scripts/measure-browser-journey.py and
baseline/control summaries. Browser-traced run also exit0 (journey-YVxFby)
but wrong Core logging env means no Core timing events (not a successful
Core trace); existing core-timing remains authoritative. Latest UI trace
first turn: browser append and execution admission ~387ms, capture and
candidate/reference/direction through ~1076ms, output contributor
collection through ~1566ms, final validation and inference admission
through 2193ms. Need meaningful deeper critical-path reduction; do not
remove owner permissions or freshness checks to hit target.

Iteration11 latest integrated 200-turn PNG V2 + hold/scroll/fault/race
running session 58064, iteration-11-long (frozen artifact), no concurrent
real model. Additional single/continuity paired scene support added to
browser harness using same reference fixtures; hold must emit no public
call, initial explicitly addressed single speaker must go straight to
output. Syntax/transport synthetic checks pass; actual comparison pending.

Additional reference single scene started session 30428, output
iteration-11-paired/sow-single/report.json when terminal. It overlaps
iteration11-long mock verification (at turn48 currently); this is
intentional stress/throughput overlap, NOT comparable latency. Never use
its wall-clock duration as a clean model speed claim. No second real
model process until this exits. Then Rtw single, Rtw continuity and
reference continuity in that order, capturing native token receipts;
do not claim full native SoW parity. Current 200-run session 58064
still live; check terminal handle before any restart.

Iteration11-long terminal EXIT1: 74 complete turns, turn75 stopped before
any public HTTP request with unavailable, under concurrent real CPU
Ollama reference workload. Raw journey-hzwiuI; host late unknown Zenoh
query warning around turn74, exact failing binding not yet established.
Directed real transport regression with 750ms checked-out owner delay:
old 500ms deadline EXIT101 InvalidHandle; new directed-only 2s deadline
passes, broadcast/synchronous remain 500ms, no effect replay. New expiry
test proves late reply rejected. Full transport 31 tests and Core build
passed after explicit user resume; execution WASM poll diagnostic check
passed. Exact artefacts directed-query-budget and iteration12/checks.
Reference single headless terminal exit0, 6 calls and 3 public beats
including an unwanted narrator reply after explicit player hold; report
iteration-11-paired/sow-single/report.json. Native app parity unavailable.

Iteration12 same matching Core/kit built, hashes frozen. Actual Rtw
single paired runtime process exited143 during first turn after four
real completed calls (requests-live.json): direct first output
870+45 tokens, then direction→unwanted narrator (invented player
posture), then another direction. No final transcript/hold verification;
cannot compare as completed. This is evidence of avoidable narration.
New direct question fast path for exactly one NPC + explicitly identified
storyteller completes after NPC, and output prompt guards actual user
identity against absent profile mentions. Native Direction/Policy and WASM
passed after adding exact roster/no-roster/two-NPC/duplicate tests.
Single-actor direction context was redundantly full profile, causing
16 KiB limit and extra validation despite no model selection; explicit
optional minEligibleSubjects=2 applied only to stock direction context,
generic phase gating, 55 policy tests + WASM + template test passed.
Chat action menu moved beside speaker to eliminate blank row; typecheck
and 79 bridge tests pass, actual screenshot verification pending.
Build iteration13 with both user-facing improvements and Core2s transport.

Iteration13 actual paired single terminal EXIT0 (journey-He71Po):
one 920+45=965 token call, one independently attributed NPC output,
explicit hold no POST/no publication. SoW same headless scene six calls
16331+1541=17872 tokens, 3 beats incl unwanted hold narration.
94.60% lower usage, but not equal raw beats. Local model still invents
Kor's position and male pronoun, so quality gap remains. Actual narrow
multi-panel screenshot confirms menu beside each speaker; no separate
dot row. Original provided PNG import-only initially timed out at
Start due unaccepted format limitations (93 assets persisted, 88
alternate greetings), not missing card. Corrected user-facing review
fixture exit0 iteration-13-original-card-reviewed/journey-2dhcT1,
actual opening committed, cover and portrait displayed, zero POST,
no private-card screenshots/transcripts. Original file untouched.
Psychology scene-wide settings collapsed behind compact status summary,
preserving explicit controls and error visibility; typecheck/79 bridge
tests passed. Iteration14 build needed before latest actual checks.

Iteration14 build exit0, frozen. Actual clean 3-turn browser + hold
with correct Core tracing exit0 journey-VddLib. Median/p95 pre-HTTP
1896/1940ms vs baseline3650/3655, first paint median2210ms, ready4512ms.
Trace zero character-direction collection for eligible single actor;
256 matched Core queries, broker median0.362ms, owner wait5.713,
caller wait10.286, total19.134ms. Target 500ms still unmet; no transport
rewrite justified by broker time. No current actual Core failure.
New explicit two-NPC exchange stock direction handles exact named
reciprocal leading instruction and standalone user request with exactly
two NPCs and complete role roster; deterministic bounded pair, no paid
director, each reply sees preceding committed text, no third narrator.
Native 13 Direction tests + WASM pass. Real group verification pending.

Iteration15 exact exchange browser combined fixture terminal exit0
journey-X6uwnP: 3 user actions (including user's exact bare phrase),
6 independently attributed mock public replies, zero paid direction,
one automatic private analysis each for Kaya, Kor and narrator. Initial
2-turn fixture failed only because 6 new entries <8 automatic cadence.
Latest V3 JSON long foreground tool run terminated SIGTERM after 3 turns,
not product terminal. Detached explicit PID/status test re-launched
at iteration-15-long-detached; PID 24715, progress >=87, no exit-status
yet. It overlaps one separate mock lost-ack fixture and short compilation,
not a clean latency claim.

Lost execution admission actual pre-fix fault test EXIT1
iteration-15-lost-execution-ack/journey-EQdw65. Deliberately discarded
successful owner response; exactly one HTTP request reached provider,
no first chunk yet, composer became enabled without unknown guard.
Exact caller token / recover read implemented as execution@3, generic
owner-scoped slot, no durable ledger, all stock callers/version/template
updated, no retired API. UI automatic recovery, retained operation on
unconfirmed observation, explicit Check reply rather than replay.
New client tests and existing lifecycle tests passed: 80 bridge, 8+29+13
native, WASM, typecheck, example WASM, template test. Build iteration16,
then direct fault regression and final integrated run.

Iteration16 exact admission recovery build exit0, matching kit frozen.
Actual fault regression EXIT0 journey-D00mNf: discarded successful
owner acknowledgement, exact recovery, one output POST, streamed
complete and one committed reply, no browser errors. Real paired
group EXIT0 journey-fcQj9N, 8 calls/8484 native tokens vs SoW
10/28788 (-70.53%), first explicit exchange 2 NPC outputs zero
director, second 3+3 free-form, 5 raw beats vs6. Still copied Kor
reply and narrator agency violation. Exact prompt replay EXIT0
iteration-16-prompt-replay, latest-stimulus variant more direct,
1342+64 vs failing1299+56; role-aligned 1222+62 still borrowed fear.
Selected separate latestPublicEvent (no duplicated text), 56 policy
native tests + WASM; actual quality needs retest. Iteration15 detached
long PID24715 reached >=190, no false unavailable even overlapping
real model and short host/compile load; terminal not yet observed.
Iteration17 build needed, then actual continuity and final integrated
long. Future CPU samples include per-live-PID cumulative CPU seconds.

Iteration15 detached long terminal EXIT0, journey-1FBFwg, 200 ordinary
turns, exactly 200 public POST + 50 automatic analysis, 401 messages
after reload, all 14 checks incl 429/503/malformed/interrupt, Stop,
Regenerate, reload, double Send and early Stop, browser/resource errors
zero. V3 JSON actual import confirmed. Deliberately overlapped another
mock Host, build activity, real group and prompt replay; no claim of
clean latency. Foreground HTTP median2737.5/p95 3839ms, paint173/311ms,
ready5630/7455; 172 deferrals, no execution transport poll failures.
Reproducible summary.json. Former turn75 unavailable did not recur.

Iteration17 matching @3 Core/kit built exit0, frozen. Includes
latestPublicEvent group prompt (56 policy tests, WASM), exact admission
recovery, explicit exchange and compact chat/psychology UI. Actual
continuity paired scene active detached PID43316,
iteration-17-paired-continuity (no other real model process). Latest
integrated 200-turn PNG V2 + fault/race/hold/scroll/persistence started
detached PID44436, iteration-17-long-final, new per-PID CPU samples.
They overlap intentionally for load tolerance; use separate short
control for clean latency. Never restart without exit-status or
confirmed dead PID. After Rtw continuity terminal run SoW continuity
same model (headless limitations), then latest actual group rerun and
blind comparative evaluation (3 scenes). Verify large-card synthetic
fixture RTWKIT_RECOVERY_LARGE_CARD=1, isolated launcher/template, latest
final fault artifacts. No paid API or user data changes.

Iteration17 actual continuity paired EXIT0 journey-m5BAL7, 3 turns
9 public beats, 18 real calls/21101 tokens. Third conditional direct
address to Kor selected Kaya first and lost the intended question despite
correct key fact in Kaya's output. Added general unique vocative
question suffix and explicit named "ask B why/where..." handoff using
existing exact bounded exchange (13 Direction tests + WASM pass).
SoW continuity headless real active detached PID49934,
iteration-17-sow-continuity; no second local model until terminal.

Core opt-in rintawa_world_data_timing added, check/build exit0,
world-data-timing logs. Original iteration17 Core binary frozen plus
hash; active long uses original. Trace records operation/time only,
no data, nested snapshot separate. Chat page/source reads previously
opened up to64 individual message/attribution snapshots. Read-only
microbench on completed isolated 32-message SQLite fixture 26.2ms
median separate vs1.67ms batch (not actual guest timing). New owner
bounded lazy batch prefix uses existing world-data::read, splits only
on message-too-large, one-message independent-property size fallback,
exact ID join, no schema/permission change; native Chat and WASM pass.
Build iteration18 (new group handoff + Chat batch + diagnostic Core),
then actual baseline/post read timing, large-card and actual group
quality. Latest @3 long iteration17 PID44436 >=84, no terminal yet.

Iteration18 actual synthetic large-card journey-7L2zvB completed;
>16KiB description/personality, first output POST 25012 bytes, no
redundant direction collection. Trace: 354 load-property calls 738.575ms,
13 read-batch calls 31.398ms, nonnested total 881.876ms (concurrent load).
Core SQLite single idle reader reuse implemented, fresh transactions and
independent pinned snapshots, rollback before return, no data caching.
Storage 40 / World Runtime 34 tests passed, Core build completed;
source.patch and logs in sqlite-reader-reuse, frozen iteration19/core-binary
with SHA256. Both repositories diff --check clean. Actual comparison
must use frozen iteration17/18 kits + iteration18/19 Core to isolate
batching and reader reuse. Latest @3 long iteration17 reached turn146;
SoW reference still alive. No additional concurrent local inference.

Iteration19 sequential supervisor PID58999 waits for both prior detached
terminal files (bounded 1h), then runs latest real continuity and group,
then three sequential 20-turn mock browser controls: iteration18 Core +
iteration17 Kit; same Core + iteration18 Kit; iteration19 pooled Core +
iteration18 Kit. Each case has independent exit-status and browser log.
Supervisor script and log under iteration-19. No parallel inference or
user home writes; actual final 200-turn run remains required after these.

SoW continuity real headless reference terminal exit0, 15 requests
(3 planner + 3 routing + 3 narrator + 6 character), 39368 input +3087
output =42455 tokens, no reported stage errors. Final recall misses
windowsill in all three outputs, repeats earlier Kaya speech, notable
actor/agency issues. Earlier Rtw iteration17 21101 tokens (-50.30%) but
incorrect initial speaker on final conditional question; do not claim
quality parity. Latest iteration19 Rtw exact handoff/conditional actual
pending in sequential queue. Reference artifact iteration-17-sow-continuity.

Iteration17 long integrated terminal exit1, journey-YwcWti: all 200
ordinary replies + all 401 persisted after reload, explicit hold, four
provider errors, Stop/regenerate, reload and double Send passed. Failed
on next reply after early Stop (turn216), output POST complete, browser
showed unavailable/limit-exceeded; read-only isolated SQLite confirms
exactly one stored turn216 reply and one early Stop player message.
Therefore display reconciliation failure, not lost provider output.
Chat now attempts bounded authoritative thread refresh (up to4, only
transient reads, existing observer backoff), independent thread read
status clears on successful apply; known terminal but exhausted refresh
blocks next generation behind Reread World, never replays generation.
Added opt-in browser regression injecting two read errors after exact
execution terminal report; assertions one output POST, visible committed
reply, no unresolved state. Typecheck initial implementation pass; final
new build and browser fault check pending. Sequential frozen tests
continue independently; latest final must use this fix as well.

Iteration19 corrected real continuity journey-SV6UI4 exit0: 13 model
calls (8 output,5 direction), 13989 input+567 output=14556 tokens,
65.71% below headless SoW continuity 42455. Turn2 exact Kaya→Kor,
no direction request; turn3 first public speaker Kor directly recalls
"в синей чашке на подоконнике" (all three required facts); subsequent
Kaya and storyteller allowed by general direction. Zero browser/resource
errors. Weak model still shows pronoun/agency defects; blind review
pending alongside actual group. Iteration20 new Chat build/typecheck
exit0, frozen 16 artifacts; sequential final supervisor PID67430 waits
for PID58999 terminal, tests injected terminal read before/after, then
200 latest full case only if after passes. Latest long iteration17
ordinary p95 6068ms under concurrent local inference, 200 completed,
full suite exit1 on saved-but-not-visible reply; summary.json archived.

Iteration19 actual group exit0 journey-3CetBP, 8 calls 8071+309=8380
(-70.89% vs reference 28788). Explicit first exchange distinct actors;
second player singular request to Kaya led to repeated prior Kor line
and narrator repeating Kaya. Direction focus even requested another
actor's reaction. Fixed bounded positive singular address with complete
attributed role roster: incidental other speaker references no longer
force paid routing, final positive speech clause recognized, one answer
then stop. Ambiguous/vocative multiple, negative, incomplete roster
retain semantic direction; explicit exchange first. 13 native tests pass,
spec amended, new actual assertions opt-in for latest frozen build.

User requested removal of duplicate selected Character card. Character
UI now uses one stable card per ID, a disclosure button with aria-expanded,
inline Edit action, same card collapses and another expands; editor uses
fresh observed item, no duplicated detail or stale selected object. Old
CSS removed. No global Character deletion owner contract exists; do not
introduce destructive cascade or fake control under a UI request. Scene
membership Remove unchanged. Iteration22 build/typecheck exit0, frozen
kit; actual dry browser journey-Loajje exit0, 4 cards unchanged, one
inline selected action, correct Edit, collapse/switch, no model POST,
character-inline-expanded.png visually inspected. Current local launcher
will sync new kit and template at next run without user data edits.

All three iteration19 20-turn traced DB browser controls terminal exit0:
pre-batch preHTTP median3022/p954063, ready6414.5/8618, WorldData host
median716.54/p951187.76; batch median3111/p953503, ready6741/7374,
WorldData median645.273/p95780.854; pooled median2178/p952857,
ready4923.5/6078, WorldData median134.163/p95231.399. load-property
calls 13801→8189→7696, read-batch120→264→237, nested snapshot excluded.
Actual aggregate host time 15874.505→12960.045→2980.244ms (81.23% less
than before); relative p95 send-to-HTTP -29.68%, still >500ms. Different
run loads/trace; not a native provider TTFT comparison. Exact artifacts
iteration-19-db-{before,batch,reuse}/{summary,world-data-summary}.json.

Iteration20 waiting supervisor superseded (no test started) by PID73416
iteration21 final. Terminal read fault old frozen UI actually passed short
injection (did not reproduce long timing); latest two-turn fault also
passed, 2 injected errors, one provider output, committed visible. Do not
claim discriminating before/after repro from these short runs; previous
200-turn failed actual display is verified. Latest final supervisor is
running real group, then real continuity, then 200-turn full case with
iteration21 kit. Iteration22 differs in Character UI only, checked above.

Iteration22 real installed launcher isolated exit0: ordinary
/home/mart/.local/bin/rintawa run installed 16 current packages, actual
Host reached running, SIGINT exit0; template-list shows Text Roleplay
sha256:37c45ee34b3456f44bfe8c9c6bd9821e094d0c8e6f628aaaa9255677e69bfca7.
User home untouched. Latest actual paired group iteration21 exit0 3 calls
3505 tokens (-87.82% reference), exact 2-NPC exchange then single Kaya
answer. Continuity iteration21 exit0 9 calls 9499 tokens (-77.63%), exact
handoff and only Kor answers final fact correctly. Independent blind
review complete in quality-blind-2: all six paired transcripts, one clean
Sol rater, Rtw mean >= comparator on all tested dimensions, no critical
player decision or explicit hidden disclosure. Residual pronouns,
recipient confusion, narrator own-role violations and literal handoff
not asked; native reference limitations remain. Detailed paired-benchmark
updated. Latest integrated 200 running PID73416>=14 normal turns.
Iteration23 candidate reduces observer hint poll200→500ms (1191 background
polls/20 turns in previous trace). Observe tests+build terminal success,
kit frozen; stronger terminal fault test delays early committed row until
terminal/faults (prior short fault old also passed, not discrimination).
PID86742 waits for final current run, then before/after stronger fault,
20-turn traced cadence control. No extra concurrent model inference.

Iteration24 Scenes responsive UI: actual 4-pane screenshot showed
unreadable 120px list/180px editor and main height beyond tab bar.
Scoped CSS stacks list above full-width editor below600px, bounds list
height, preserves independently scrollable editor, tab layout reserves
height and hidden editor cannot duplicate Current scenes. Plain labels.
Typecheck/build exit0, actual isolated dry journey-JOhdn4 exit0; assertion
narrow width and bounding rect, tab hides/restores one panel, Character
inline check also passed. scene-narrow-stacked.png visually inspected.
Latest frozen iteration24 includes iteration23 cadence candidate (pending
20-turn control), no backend contract change. Long iteration21 currently
turn65, one concurrent dry UI check/compilation stress; not clean latency.

Pooled 20-turn measured CPU/paint: Core parent/overlapping tree CPU
lower-bound 118s before vs74s pooled (same ordinary turn count, -37.3%),
browser tree22→14s. Pooled preHTTP p95 2857ms; provider-chunk→visible
p95 234ms meets 250ms target (before226, batch247). Core RSS p95
314880→321564KiB, browser RSS p95 1017536→1085260KiB; whole-second
ps, RSS double-counts shared pages, one separate-run sample each. Do
not claim memory improvement. Remaining preHTTP latency investigated
with additional queued 5-turn Core transport/runtime+DB trace
iteration-24-core-timing PID92305 after cadence controls. No speculative
transport redesign before measurement. Usage fault harness now supports
valid exact 137/11/43 receipt then malformed stream, verifies actual
failed terminal log/no retry/Continue in separate isolated UI run.

Actual usage-malformed browser journey-Xa5GDf exit0 (iteration24 kit),
three output POSTs total: ordinary, deliberate malformed after usage,
manual Continue. Host raw terminal `Inference failed` reason
invalid-provider-stream and exact cached_input_tokens43/input_tokens137/
output_tokens11, no implicit replay, zero browser/resource errors.
This is deterministic supplied accounting, not a real invoice or actual
provider cache measurement. Full long iteration21 >=115 ordinary turns.

Iteration21 final integrated long journey-o5csBW terminal EXIT0, all
200 normal turns and 401 history messages after reload, 15 checks
including PNG V2 import/setup, scroll, explicit hold, HTTP429/503,
malformed/interrupt, Stop/regenerate, reload/resume, double Send and
early Stop/Continue. Zero browser/resource errors. 214 output +53
analysis POSTs across complete suite; normal turns exactly one output
per turn. Summary p95 preHTTP2466ms (median2269.5), paint239ms,
ready5321ms, no claim clean provider latency (overlap separate UI/usage
checks). Core tree CPU lower bound694s, browser108s. Stronger terminal
read regression pre-fix iteration23 journey-bF2EIB EXIT1 at one
committed reply visible, exactly one HTTP200 and one stored marker
verified read-only SQLite; reproduces known display bug even in short
fixture. After-fix current run active. Next cadence and Core timing controls
queued. No need repeat pre-fix test unless changed inputs.

Stronger terminal-read regression after-fix journey-fn1wBj EXIT0,
exactly two injected read failures after terminal (unavailable and
limit-exceeded), one output POST for first turn, visible committed
reply, no unresolved state, second normal turn works. Before-fix
journey-bF2EIB EXIT1 same harness, stored exact reply but zero visible.
Both zero browser console/resource errors. This is discriminating
actual browser reproduction and fix; earlier short variant was not.

Cadence candidate iteration23 actual 20-turn journey-I2qC2D EXIT0:
background polls1191→506 (-57.5%), preHTTP median2178→2008.5/p95
2857→2272 (-20.5%), paint234→224 p95, ready6078→5071 p95, Core tree
CPU74→63s/browser14→9s, RSS p95 Core321564→335252KiB/browser1085260→
1091352KiB; not exact same run load; retain candidate. Iteration24
5-turn full Core trace EXIT0 journey-yQX4mV, 260 matched preHTTP directed
queries, broker transit0.273ms median, owner wait4.945, caller wait10.25,
full17.387ms; task due-late5.625/p9516.656ms. 1197 negative replies but
broker cost negligible; no direct transport rewrite. Periodic task minimum
10ms, cannot simply shorten. Proposed additive transport-ready pump spec
transport-ready-task-pump.md; explicit user decision requested per Core
AGENTS on public contract addition. No implementation before approval.

Official SillyTavern native reference now available: public release
82b64a45c34facbc98ff4b9f33c067d3ccab6a17 v1.19.1 cloned to ignored
sillytavern-reference/source, npm ci --omit=dev --ignore-scripts
exit0 (667 deps, isolated cache); config loopback only, browser auto
launch/extension updates/downloads disabled. Native UI mock benchmark
dry-3 EXIT0, card import and all 7 synthetic player actions using actual
ST browser prompt pipeline; setup uses native group API and normalizes
initial synthetic opening via ST chat functions, not a full GUI creation
benchmark. Default Natural/SWAP activation; actual counts differ across
runs due inherent random activation. Dry1 initialization race and dry2
Send mutex/save race corrected in harness. Repro script
scripts/recovery-sillytavern-benchmark.mjs. Real native reference pending
PID104316 waits for latest iteration24 full 200 PNG V3 run PID99688
(now >=99), then pinned Ollama model options and no paid API. This will
replace structural-only ST comparator caveat with measured actual native
prompts; compare useful beats and disclose setup/default differences.
Transport-ready additive Core API approval still pending; no change made.

Latest iteration24 integrated 200 PNG V3, journey-s1aSKa EXIT0. All
200 ordinary turns, 401 messages after reload, all15 checks incl
artwork, scroll, hold, 429/503/malformed/interruption, Stop/regenerate,
reload, double Send and early Stop resume. Zero browser/resource errors.
Summary median preHTTP2275.5/p952402, paint165/p95247, ready4975.5/
5205ms, Core CPU lower bound691s/browser102s. 214 output +53 analysis
POSTs all suite, ordinary single actor one output/no paid direction.
This is final integrated proof for latest current implementation before
any proposed Core API. Native ST real benchmark PID104316 now started,
config/import passed. Dry native ST source inspection confirms ASCII
word extraction cannot mention-match Cyrillic names; disclose random
Natural activation, compare actual useful beats, not just token totals.

Native ST actual real-native EXIT0, 7 player actions/9 calls/0 errors,
same local pinned model. Single ST964 vs Rtw965 (first input154 vs920),
group ST1955 vs Rtw3505, continuity ST1865 vs Rtw9499. ST substantially
cheaper prompt and no paid director; ignored hold and incomplete first
explicit exchange. Independent blind quality-st reviewer Rtw mean >=ST
all6 dimensions (agency5/3.33, memory5/4), both fail literal requested
why question. Token economy vs ST not met. Actual paired-benchmark
updated, raw fixture/requests. Compact guard-only replay iteration25
EXIT0, six cases, input -217..230 tokens each but worsens some recipient
and handoff errors, narrator still controls NPC; do not adopt blindly.
Focused diagnostic iteration26 PID queued/running: compact history
column tuples, role-specific instructions, exact handoff focus, and
one direction output with explicit continueAfterReply false/true
(private model schema). Evaluate before product changes. Core additive
public API approval still pending; no implementation.

Focused iteration26 diagnostic EXIT0: first direction input538→471,
selected Kaya relevant key acknowledgment + false continuation (instead
of unrelated fear and 3 decisions); output replay inputs saved205–304
per case, exact handoff literal why question and final key recall, shorter
narrator still minor invented whisper, pronoun/recipient weaknesses
persist. Implemented private model continueAfterReply flag (absent/false
ends, true bounded below cap), compact history column tuples, role-specific
short guards, exact bounded handoff target/question in current selection
focus. No public owner/Selection contract/ACL changes. Native Direction
14 + Policy56 tests pass, iteration27 all WASM/template build exit0, frozen
kit. Real browser continuity/group/single sequential supervisor started;
new exact first-fact reaction and literal why-question assertions. Core
transport-ready task approval still pending; no Core change. Latest prior
iteration24 full 200+15 regression remains verified, rerun after final
prompt candidate accepted. No paid model calls.

Iteration27 actual continuity journey-6UM1KR EXIT1 (quality assertion,
not runtime error). First fact exactly one director+one relevant Kaya
reaction, literal why-question from Kaya then Kor, final Kor correctly
selected but evaded concrete key location. 5 calls 4073+177=4250 tokens
(-55% prior Rtw9499) but unacceptable recall regression. Group/single
sequence stopped as designed. Exact failed final-request replay
iteration-28-recall-replay EXIT0: targeted direct instruction and guard
variant both recall exact blue cup/windowsill and correct placement
attribution. Added conditional factual grounding only to direct
selection, Direction14 tests pass; iteration28 build exit0 frozen.
New actual continuity/group/single supervisor PID in iteration-28/real-pid.
No speculative global prompt additions or hidden retries. User approval
Core API still pending, no implementation.

Iteration28 full actual continuity EXIT1 at handoff literal question
assertion (semantic dialogue/second reason present, but first asked a
different question); no final recall exercised in that World. Exact
failed iteration27 final recall replay both variants passed; conditional
direct fact instruction retained. New iteration29 removes unreferenced
raw UUIDs from model identity anchors, preserves aliases and exact
anchored references only when model-visible text/data uses them (no
data/owner contract changes), and explicit handoff preserves exact
question with direct pronouns. Direction14 + Policy56 native tests pass,
full build exit0, all three real scenes independently queued PID in
iteration-29/real-pid. No external paid or user data. Aim to reduce
random World identity noise and cost, verify actual continuity/globally.

Iteration29 all three real browser scenes EXIT0, actual continuity
journey-acWam3 5 calls3544+172=3716, group journey-4YJ02z 3 calls2190+75
=2265, single 1 call675+50=725, no browser/resource errors. Relative ST
964/1955/1865: single lower, group +15.9%, continuity +99.2% (previous
+409%). Exact handoff question and final fact pass, but continuity first
Kaya falsely claims she placed player key; final Kor repeats Kaya's
attribution. Cannot claim quality complete. Generic guard replay
iteration30 EXIT0 but failed ownership/pronouns. Targeted explicit player
attribution + direction replay iteration31 succeeded (Mart placed key).
Iteration32 uses exact quoted latest player statement with explicit role
and conditional ownership guidance, retains other actors' structured
latest events. Policy56 tests and full build exit0; all three real
browser scenes queued independently, PID iteration-32/real-pid. User
Core contract approval remains pending; current Core unchanged.

Iteration32 actual all three scenes terminal exit0, continuity still
incorrect player ownership despite exact question/recall, because
conditional wording differed from successful replay. Verified actual
first request and successful replay messages byte-for-byte same except
one suffix (the conditional clause). Removed that clause to use exact
measured wording; Policy56 tests pass, iteration33 full build exit0,
frozen kit; all3 actual real sequence running PID iteration-33/real-pid.
No speculative other prompt changes until outcome. This is a known
weak-model narrative defect, not a transport/data bug; prior integrated
reliability proof still valid for frozen iteration24, latest final pending.

Iteration33 all3 actual paired scenes EXIT0: single729 tokens, group2340,
continuity3680 (5 calls), exact key author now Mart in first and final,
literal why question and hold pass. Independent blind three-way final
quality-blind-final-33 completed, latest Rtw best all mean dimensions,
only one satisfying all7 explicit checks; no critical ownership/player
agency failure, weak pronouns remain. ST actual still cheaper group/
continuity; measured ST median preHTTP215ms vs Rtw2107ms (separate
native runs,6/7 requests). Goal latency and token comparison incomplete,
Core public API decision pending. Latest full validation sequence PID
137309 running hybrid real memory then large card/group mock/200.

Latest real hybrid Memory iteration33 journey-iPb5es EXIT0: real
extraction, 20 ordinary turns, exact recall beyond latest32 history;
large card actual EXIT0, group mock automatic defaults+explicit
exchange EXIT0. Latest full integrated 200 running PID137309.
Execution callback measured 3297.504ms/507 in 5 public preHTTP windows;
private exact-byte validation reuse implemented (fresh storage read each,
ID+complete raw equality, no revision-only shortcut), native Execution30
tests pass, iteration34 build exit0 frozen, actual before/after 20-turn
full trace queued PID142404 after latest long. Core API untouched.
`measure-core-timing.py` now includes package callback aggregation and
explicit window selector; reproduces 3297.504ms original evidence.
Interim enforceable regression budgets documented and checker added;
latest 24 long and33 paired budgets pass, old17 stress fails expected.
500ms target explicitly not redefined; ST latency/tokens remain gap.

### Startup and continuity continuation

- Exact Mushoku Tensei PNG import (isolated, without sending card contents
  to a model): `mushoku-import-initial/journey-TNSrDw`, exit 0.
- Actual cold create/activate 39498ms, restart 38240ms and 37701ms
  (`world-start-baseline/journey-dEp2rs/startup-timing.json`).
  Instrumented composition ~32–34s, repeated WASM compilation ~32s,
  prepare world ~160ms. No evidence that preserving guest memories is
  necessary for faster restart.
- Core now shares a bounded immutable compiled-code cache within an engine
  (no shared guest Store, authority, or World state). Native identity test
  and Core build passed; actual browser control in progress under
  `world-start-cache`. Cold-first startup and UI responsiveness still
  require verification/improvement.
- Shell distinguishes actual transport closure from read errors; transient
  reads during lifecycle are progress rather than reconnect alerts. World
  activation no longer sets global action busy. Typecheck and shell build
  passed; real browser verification pending.
- New scene psychology enrollment enables automatic recollection extraction
  in the existing joint analysis; no new provider request introduced.
  Automatic NPC/location discovery and bounded temporary identities are
  specified, not implemented (`docs/specs/autonomous-world-continuity.md`).

Update: actual browser cache experiment passed (exit 0):
`world-start-cache/journey-2SlgBE/startup-timing.json` cold 40300ms,
warm 1333/1404ms (27–29x faster restart). Actual latest shell
`iteration-35-startup/journey-iUJxM6/startup-timing.json` recorded no
shell error alerts, warm 2281/1805ms, cold 51853ms under concurrent
workload. Long frozen33 journey completed exit 0, 200 turns and 401
messages persisted after reload, provider faults and Stop/Continue
checks passed. Fresh automatic memory browser test reached normal
turns with extraction enabled without settings actions.

Disk cache browser control passed exit 0
(`world-start-disk-cache/journey-qBQZuL/startup-timing.json`): second
Host process opened the same World in 1950ms, total cold process start
plus activation 2688ms. First compile 77.25s under concurrent CPU work;
one transient read alert still appeared. Host private-cache directory
safety unit test passed. Automatic memory production-default browser
control passed exit 0 (`iteration-35-memory/journey-R7KIDB`): real local
model extracted and later recalled the exact fact beyond 32 public
entries, with no manual psychology setup. Iteration34 baseline control
timed out before wizard; candidate passed, so no valid paired performance
claim yet.

Nonblocking Core preparation browser control passed exit 0
(`world-start-background/journey-QblzqQ/startup-timing.json`):
cold create/activate 31835ms, a new Home surface and authoritative
pending-World read completed **335ms while compilation was still pending**,
warm restarts 1717/1700ms, second Host process activation 2183ms
(2825ms process + activation). No shell error alerts. Native lifecycle
tests 4/4 including superseding stop before compile completion. The cold
compilation cost remains ~30s but is no longer on the cooperative pump.
Test used Kit35, not the later Home pending indicator change.

Native world-session regression additionally verifies an already active
World can stop while another World is compiling (4/4 pass). Shared
UI status presentation now translates common technical error codes while
retaining operation outcome and raw codes for recovery; Bridge/UI tests
20/20 passed. Home/rail show pending lifecycle state; Psychology selectors
have visible Conversation and Character labels. Root App now attempts
bounded automatic reconnect without replaying writes; real socket fault
test pending. Unsaved in-frame draft durability remains a separate gap.

Valid sequential 20+20 control completed, both exit0 on the same frozen
background-preparation Core, mock provider, no concurrent model calls
(`iteration-34-recheck/kit-33/journey-kv6NcG` and
`kit-34/journey-vIEM1H`, exact artifacts and Core recorded alongside prior
frozen builds). Exact-byte Execution profile cache reduced median/p95
Send→public HTTP 1983/2309ms to 1835.5/2064ms; visible 2341.5/2709
to 2140.5/2434ms; provider chunk→paint 162.5/221 to 158/191ms; ready
4616/5049 to 4378/4611ms. Matched public preHTTP Execution callback sum
13377.04ms/2073 callbacks to 9704.104ms/2057, ~27.5% reduction.
Retain cache; no claim that the 500ms target has been reached.

### Automatic entity discovery (approved user decision)

User approved a replaceable discovery extension using existing owner
contracts rather than Core/domain hardcoding. Package
`packages/world-discovery` implements public observation, bounded shared
NPC/location inference, native Character/Atlas writes and guarded Scenes
membership; durable per-conversation journal records attempted head and
stable allocated IDs before effects, and provenance is stored on the
native item. UI exposes automatic enable, Keep, and remove from original
scene without deleting history. Stock Text Roleplay includes it with
narrow per-owner ACLs. New package native/wasm and template unit checks
passed. Initial frozen38 real browser test proved Mira native profile and
scene membership, West Hall native location, but failed the two-record
assertion: durable property became visible before its ticket was polled,
leaving a stale receipt for the second entity. Fixed exact ticket
retirement and improved bounded forward observation; iteration39
rebuild/retest in progress. Do not claim the full lifecycle passed yet.

Iteration38 startup/reconnect browser test passed exit0: first start
42.39s including new extension, Home response 304ms during preparation,
actual socket close recovered in 863ms without lifecycle replay,
warm ~1.8s and new Host 2.486s; one fleeting manual reconnect alert
during automatic recovery. Root connection-state presentation corrected
for next build.

Frozen39 first browser attempt passed the substantive new native checks:
both provisional records, both persistent Scene memberships, and direct
Mira response from her own attributed Character. The test then failed
because its own repeated same user string violated the fixture's
one-identical-message assertion (not unexpected transmission). Corrected
the fixture to use unique messages; recheck running separately. Frozen39
exact Mushoku PNG import exit0, no model requests or transcript capture
(`iteration-39-mushoku/journey-UyQvmL`). Startup exit0, root socket
reconnect 810ms, Home 281ms, warm1.78/1.82s, second Host2.49s; one
fleeting closed-read alert fixed in subsequent shell source.

Execution candidate: retain exactly measured canonical JSON size of immutable
profile/targets/policy and call plans; count changing values via a nonallocating
serializer rather than allocate Vecs on every poll. Original byte-accounting
formula verified against candidate throughout a full native run, Execution
31/31 tests pass. No relaxed retention budgets or skipped live profile checks.
Actual paired latency control pending.

Frozen39 corrected browser test completed exit0
(`iteration-39-discovery-recheck/journey-gfMUEa`): both native records and
scene membership, independent NPC reply, repeated discovery without
duplicates, Keep, and retirement preserving history. First real discovery
attempt failed in the test proxy itself (double HTTP headers before
forwarding Ollama); fixed before next real test.

User then requested owner-contributed discovery rather than hardcoded
Character/Atlas behavior. Implemented generic contract crate
`crates/discovery-contracts`, multiple-provider descriptor/catalog/
create/get protocol plus exact peer operation. Character and Atlas
contribute their own kinds, data/asset ownership remains in each owner;
observer no longer has foreign-specific branches or asset-import grant.
Dynamic schema, native pure third-kind test and WASM checks pass.
Frozen40 stock build exit0; independent Relic fixture built after
fixing test-only in-memory SQLite WAL seed issue. Actual three-owner
browser test, real stock local inference, startup and private import
are running/queued. Future generic AI-owned state + scripting and strict
removability/no-foreign-write boundary recorded in
`docs/specs/ai-world-state-and-automations.md` and actual Core continuation.

Frozen40 real local discovery succeeded at the actual owner/contributor
path: the model returned both exact kinds and names, 394 input + 87
output tokens (481 total), native creation/membership, independent Mira
reply, deduplication, Keep and retirement all passed. Overall exit1 was a
test-only quoting bug in the final toggle CDP selector, now fixed.
Frozen40 exact Mushoku import and startup exit0. Independent third
contributor attempt revealed a real concurrency defect rather than a
contract-selection failure: second public output was discarded as
stale-context when the observer committed membership during inference.
Latest observer requires a committed assistant head before starting,
uses coalesced Chat change hints with slow fallback sweep, and does not
relax publication guards. General atomic background-mutation/foreground
admission barrier requires the pending user public-contract decision.
Frozen41 build and third-contributor test are queued after the exact
frozen40 Execution-only performance control. User-facing review controls
now keep unconfirmed actions locked until explicit authoritative reread;
read errors clear after successful refresh.

Execution retained-size candidate accepted from exact sequential control:
`iteration-40-execution-control/{before/journey-RyaIup,after/journey-CZZ8b8}`,
same frozen40 stock packages except execution.rtw, same Core, 20+20
actual browser turns both exit0 and interim budgets pass. Median/p95
Send→public HTTP 1972.5/2177ms → 1535/1758ms; visible 2348/2552 →
1886.5/2034ms; ready 4544.5/4911 → 3859.5/4156ms. Matched Execution
callback sum 11006.990ms/2066 → 2939.344ms/2076 (~73.3% reduction),
p95 callback 15.695→3.931ms. Preserve candidate. 500ms target remains open.
The two-turn local discovery sample usage guard passes at 481 actual
tokens; new background discovery call count is separately enforced
rather than hidden in narration/psychology totals.

Frozen41 independent third-contributor browser **exit0**:
`iteration-41-third-contributor/journey-bCXHKZ`. Dynamic schema included
example.relic; one joint discovery request produced all three native
records, exact Relic-owned property plus generic Scene membership verified
in the isolated fixture DB, no observer branch for the third type.
Character/Atlas memberships, independent Mira reply, original attributed
source preview, dedup, Keep, retirement and persisted automatic disable
all passed. This proves the user-requested contribution mechanism, not
yet the general concurrent foreground barrier (approval pending).

Frozen41 real local discovery browser exit0:
`iteration-41-discovery-real/journey-vFBT9c`. Qwen 4B actual
structured analysis produced both native entities (420 input + 85
output tokens, 22.67s including 7.23s model load); independent NPC
reply, membership, dedup, Keep, retirement and automatic disable all
passed. This is background work, not a prerequisite to first public
token. The deterministic overlapping foreground/discovery regression
is prepared separately; it is not yet evidence of a fix.
The frozen41 discovery usage regression guard also passed (one actual
request, 505 tokens against the 800-token interim bound).
Frozen41 startup browser exit0:
`iteration-41-startup/journey-pp6xDF/startup-timing.json`. Cold creation
43.816s, Home accessible in 491ms during preparation, actual root socket
automatic reconnect 875ms, two warm restarts 1878/1877ms, second-Host
activation 2604ms, zero shell errors. Cold latency remains open.
Frozen41 private Mushoku PNG import-only browser exit0 again:
`iteration-41-mushoku/journey-QgyHNj`; new World, reviewed external
metadata, card import, start, World rail artwork and narrator portrait
all pass. No inference or private transcript capture.

Deterministic foreground/discovery overlap regression reproduced on
frozen41 (exit1, `iteration-41-discovery-overlap/journey-R7OjnZ`).
The mock joint discovery response was deliberately held until the third
foreground HTTP request began (1796333922453ms), then completed 5ms
later. Foreground provider streamed and closed cleanly with HTTP 200 at
1796333929153ms, but authoritative Chat contained zero matching published
replies and displayed "Generation stopped: stale-context." This confirms
that checking the assistant head before observation alone is insufficient.
The fixture must pass unchanged after the proposed atomic admission
barrier is implemented; no publication guard relaxation. Waiting for
the user's explicit contract approval while independent Chat performance
control proceeds.

Chat failure presentation follow-up (source after frozen42): replace
raw stale-context with explicit changed-scene/conversation guidance and
clear indication that the unfinished reply was not saved; do not claim
every unavailable service is an incompatible old World. Unknown outcomes
retain exact identifiers/reason behind a collapsed technical-details
section, and successful explicit reread clears the resolved notice.
Strengthened hold regression to assert no alert/unknown state rather
than a brittle substring. Typecheck and browser SDK tests passed
(84/84); actual browser error states are pending next package build.
Related Chat draft fix: each open panel now retains separate in-memory
drafts by conversation; switching chats cannot carry unsent text into
the wrong conversation, and a delayed committed append clears only its
own draft. This does not imply persistence across panel destruction or
Host restart. Added opt-in browser regression for two conversations,
distinct drafts and zero public requests from switching.

Frozen42 Chat-only control passed both 20-turn browser variants (exit0,
`iteration-42/chat-control/{before/journey-CxyLQC,after/journey-eEzU2Y}`).
Same stock RTWs except Chat, same Core, identical median/p95 public
request bytes. Median/p95 pre-HTTP 1486/1750 → 1459/1781ms; visible
1871/2126 → 1783.5/2183ms; ready 3923.5/4272 → 3899.5/4180ms.
Both interim budgets pass. Chat callback sum 4849.681ms/2095 →
4511.496ms/2058; max 113.373→59.689ms, p95 6.688→10.315ms.
Keep the simpler bounded page reuse, but do not claim significant
latency improvement: p95 pre-HTTP did not improve. World-data
non-nested median per window 136.736→136.620ms. Raw comparison and
trace analysis in both control directories. Remaining overhead is
dominated by cooperative owner/caller scheduling (matched route median
12.279ms, ~69 matched routes/turn, owner wait 6.44ms and caller wait
5.651ms). 500ms target remains unmet.

Frozen43 short fault/recovery browser exit0,
`iteration-43-fault-recovery/journey-6M53sK`. Three ordinary
streamed turns, explicit hold, usage-before-malformed receipt, 429/503/
malformed/interrupted stream, Continue, Stop with retained prefix,
Regenerate branch, reload/resume, double Send and early Stop passed.
Reviewed actual rate-limit and resumed screenshots; no browser/resource
errors. The draft opt-in was added after the validation shell had read
its argument list; this completed run does **not** prove draft isolation.
A standalone draft probe remains pending.

Next private Narrator latency candidate: when the exact owner names
RPC has actually returned, continue directly; skip missing optional
documents in the same bounded callback and still perform at most one
actual incremental asset-read step per tick. Preserve capture/profile/
name checks and output bytes. Correct installed WASM target check
`cargo check --offline -p rintawa-narrator --target wasm32-unknown-unknown`
passed (initial wrong wasm32-wasip2 check failed because that target is
not installed). Actual matched control pending.

Frozen43 default group browser exit0
(`iteration-43-group-mock/journey-3YGDGs`): three independent exchanges,
two attributed beats each, both manually created NPCs automatically
produce private psychology analysis.

The resumed real Memory probe technically exited0
(`iteration-43-memory-real-resumed/journey-V1KMti`); extraction was
correct (1119 input + 467 output tokens; stored explicit source fact),
20 public turns committed, original fact absent from the latest
32-entry transcript and included in the Memory projection. However,
manual inspection of the actual final response exposed a semantic
failure that the previous assertion missed: to "Where did I leave the
copper key?" it replied that the blue cup sits **empty**, contradicting
the stored fact. The 2348 input/19 output token recall request therefore
does not prove correct long-range recall. Strengthened browser
assertion to require the key-in-cup relation in the newest answer
rather than merely matching the cup name. The existing narrator
guard foregrounds environmental narration despite direct questions;
run same-recorded-request prompt replay before changing it. No
acceptance claim until semantic recall is verified.

New Memory recall ranking candidate (no persistence/Core/public wire
change): stock Memory uses the existing history projection; owner-local
bounded property-value pages scan both existing semantic and literal
record kinds; latest stimulus lexical ranking, at most two relevant
literal fallbacks, dedup exact visible text and extracted source evidence.
Only selected records undergo full exact owner reread, with final
subscription check; no extra LLM calls. Native regression places the
relevant extracted/raw facts beyond the oldest64 and outside recent8,
excludes suppressed/foreign/out-of-checkpoint and duplicate records,
simulates stale ranking page, checks stable fingerprint, and verifies
recent-tail fallback with explicit truncation beyond the 512-row cap.
See `docs/specs/memory-recall-ranking.md`. Added opt-in 60-turn actual
hybrid fixture (fact at turn36, later mock extraction batches evict
recent8 and replace cognition; isolated DB verifies both); exact real
answer and visible publication still required. Latest WASM/native checks
and browser control pending.

Frozen43 complete 200-turn browser journey exit0
(`iteration-43-long/journey-jAJHBY`), detached after the previous
controlling session was terminated by SIGTERM. All 200 streamed turns,
401 messages exact ordered after reload/pagination, scroll-up while
streaming, hold, 429/503/malformed/interruption, Stop, Regenerate,
reload/resume, double Send/early Stop passed, no browser/resource
errors. Interim budget guard exit0: p95 Send→public HTTP 1766ms,
provider chunk→paint 211ms, ready 4292ms; 50 automatic Memory + 50
automatic discovery calls. 500ms engineering goal remains open.
This run is frozen43, before the new Memory relevance candidate.
Latest Memory-ranking source native 47 tests and installed WASM target
check exit0; actual stress fixture pending.

Actual draft-isolation before/after browser control:
`draft-isolation-control/frozen42/journey-NX30aM` exit1 reproduced
the first conversation's unsent draft appearing in a new chat;
`draft-isolation-control/frozen43/journey-HCmStJ` exit0 verified
new chat initially blank, each unsent draft restored only in its own
conversation, and no extra public provider call. Inspected rendered
draft-isolation screenshot. This is panel-local draft isolation, not
durability across panel destruction.

Same recorded synthetic native LLM recall replay
(`memory-answer-replay/report.json`) confirmed the narrator guard
was part of the semantic defect: both append/prioritize variants
answered exactly "The copper key sits inside the blue cup on the
windowsill." (2388 input/14 output tokens), whereas the original said
the cup was empty. Adopted the exact append variant for narrator
only; Policy native 56 tests pass. The initial cognition brevity
candidate reduced output 467→362 tokens but falsely attributed the
player's key statement to the observer and implied it was missing:
rejected. Second grounded candidate
(`memory-answer-replay/grounded-report.json`) preserved the player
as source, exact key location, kept only one durable recollection
and three beliefs; actual input/output 1199/302 vs 1119/467
(total 1501 vs 1586). Adopted exact measured wording, without
schema changes or additional calls. This is one controlled prompt
replay; actual integrated recall remains to be proven.

Frozen44 integrated 20+20 sequential actual browser control exit0:
`iteration-44-control-{before/journey-bXM9TQ,after}`. New Memory
ranking, Narrator bounded microsteps and grounded prompts versus
frozen43, same Core, same deterministic fixture. Median/p95 public
HTTP request bytes 7229.5/8691→4952.5/7082 (~31.5% median reduction;
bytes, not actual token receipts). Median/p95 pre-HTTP 1446/1710→
1391.5/1566ms; visible 1764.5/2065→1704.5/1902ms; ready 3802/4191→
3706.5/4067ms. Both regression budgets pass. Memory callback sum
1190.685ms/2061→805.302ms/1962 (max56.958→19.221ms), Narrator
957.802ms/2076→770.296ms/1975. Evidence supports retaining integrated
candidate; no separate causality claim for each change. New long-range
semantic stress fixture running; 500ms objective still not met.

Frozen44 60-turn Memory stress stopped after turn40 (exit1,
`iteration-44-memory-stress/journey-h2Gmdh`) at the UI assertion,
not extraction: read-only isolated fixture DB proves the paid model
correctly stored the player-attributed key-in-blue-cup recollection
with exact evidence, 1212 input + 280 output tokens. Memory panel's
first archive page was oldest; with 28 extracted records, newest
was invisible despite committed automatic update. Fixed locally
without changing owner API: existing recentIds are resolved through
exact owner reads, merged/deduplicated with the archive; cached old
bodies are reused only on exact summary revision, active recent
records win over stale page summaries, and new authored memory is
inserted visibly. Typecheck and 84 browser SDK tests pass, actual
same stress regression remains pending. Added authored create/edit/
suppress checks for a populated archive.

Frozen45 full 60-turn actual Memory stress exit0
(`iteration-45-memory-stress/journey-RJhXpz`). Fact at player turn36;
paid analysis correctly attributed and persisted the exact key
location (1212 input/280 output tokens). UI now showed newest
extraction. Subsequent mock cycles created 43 total recollections,
evicted key from recent8 and replaced cognition; isolated DB proved
both and raw observation beyond first64. At turn61 actual Qwen
answered "The copper key sits inside the blue cup on the windowsill."
(1641 input/14 output tokens; previous failed 20-turn recall used
2348 input, but different history, so not a matched token control).
Exact answer committed in newest visible reply. New authored memory
in populated archive, edit-in-place and suppression passed; DB
retained the suppressed edited record, no extra public inference.
No browser/resource errors.

Actual screenshot inspection revealed a separate CSS defect despite
DOM text assertions: with many memory cards the capped grid shrank
rows into clipped empty-looking bars. Fixed intrinsic grid row sizing,
text wrapping and alignment; added explicit geometry/scroll assertion
to actual memory fixture and a separate 20-turn all-mock visual archive
fixture. Visual before/after control is pending next package build;
do not claim the screenshots visually acceptable until that passes.

Frozen46 actual Memory visual control:
`iteration-46/visual-before/journey-bUS0JU` exit1, verified actual
22.66px collapsed card containing a 66px preview and 42px text,
clipped; `iteration-46/visual-after/journey-d3Pgq1` exit0,
20 mock turns, large archive scrolls at intrinsic heights. Reviewed
actual `memory-archive-visual.png`: readable latest cards, wrapping,
scrollbar; no real model calls. Frozen45 semantic stress already
passed, CSS-only revision does not alter owner/prompt behavior.

Frozen45 real paired single exit0 (740 native tokens, cap800);
group and continuity stopped at legacy fixture call-count assertions
because automatic discovery was introduced after those fixtures and a
separate mock background request was included in "public" call count.
Group actually produced two independent attributed NPC beats followed
by one singular addressed reply (three real output calls, 2337
tokens); continuity first fact correctly attributed to Mart and
exact why handoff/independent Kor response preserved. Do not claim
full comparative gate from those failed runs. Updated the paired
public-only fixture to explicitly disable automatic discovery through
the actual UI, like its existing explicit Memory opt-out, and assert
no hidden background requests. Default behavior remains covered by
separate discovery/group/200 fixtures; no weakened call assertions.

Rejected removing un-authored narrator boilerplate after seven
same-recorded-request local replays
(`narrator-default-replay/report.json`): saved ~78 input tokens
per reply, but single candidate invented Kor's current bodily reaction
and continuity candidate dropped exact windowsill detail/author anchor.
Keep the existing tested prompts; token reduction alone is not
acceptance. Latest matched public-only rerun pending.

Frozen46 corrected public-only matched browser comparison all three
exit0, background Memory and discovery actually disabled and no
background requests:
- single `iteration-46-paired-single/journey-ns1KNn`: 686+54=740
  actual tokens, one output, explicit player hold no request/publication;
- group `iteration-46-paired-group/journey-9WwZDj`: 2227+110=2337,
  three outputs, independent Kaya/Kor exchange then one addressed Kaya;
- continuity `iteration-46-paired-continuity/journey-TXKTDk`:
  3537+149=3686, one direction + four outputs, exact player attribution,
  exact why-handoff, independent Kor response and correct blue-cup/
  windowsill answer. All actual usage guards pass. Single weak-model
  wrong-gender pronouns remain; no claim of flawless narrative semantics
  or token parity with native SillyTavern. Latest 200-turn integration
  running separately.

Frozen46 latest integrated 200-turn browser exit0:
`iteration-46-long/journey-rAK7z4`, 401 exact ordered messages after
reload and pagination, no duplicates, provider failures and recovery,
Stop/Regenerate, early Stop/double Send all pass. Interim budget exit0:
p95 pre-HTTP 1762ms, chunk→paint 214ms, ready4291ms, 50 Memory and 50
joint discovery background calls. All three corrected actual paired
fixtures also exit0. The 500ms internal latency target and ST combined
token cost gate remain unmet. Latest exact private import/startup
controls continue separately.

New provider-local 429 cooldown candidate: per saved connection,
active provider instance, numeric Retry-After bounded 1–300s (5s
fallback), monotonic, no automatic replay. All generation consumers
share admission; new invocation during cooldown returns known
not-started before reading key or issuing HTTP. No global cross-World
quota claim or persistence change. Provider native17 tests and installed
WASM target check pass. Before/after actual browser control queued.

Frozen46 exact private Mushoku import-only exit0
(`iteration-46-mushoku/journey-dy16l8`), artwork and narrator portrait,
no inference/transcript capture. Latest startup browser exit0
(`iteration-46-startup/journey-0ApukK`): cold35.944s, Home during
preparation298ms, actual reconnect799ms, warm1772/1753ms,
second-Host2432ms; no shell errors.

Provider 429 cooldown matched browser control exit1 before
(`iteration-47-cooldown/before/journey-NEov95` sent another external
request inside Retry-After) and exit0 after
(`iteration-47-cooldown/after/journey-tjRyUU`): no second external
request inside 8-second cooldown, visible rate-limit notice, exact
committed user message retained, explicit continuation sends one
successful request after expiry. This is per active provider/connection,
not account-wide multi-World rate limiting.

Frozen47 full short fault suite exit0
(`iteration-47-fault-recovery/journey-Vm7oqe`): default 1s Retry-After
still permits explicit Continue after the normal preparation delay;
usage-before-malformed, 429/503/malformed/interruption, hold, Stop,
Regenerate, reload, double Send/early Stop pass. Artifact comparison
against frozen46 changes only ai-provider.rtw and TextRoleplay.rtw.

Rejected second compact public prompt candidate after all eight exact
recorded output replays (`compact-public-prompt-replay/{report,remaining-report}.json`).
Initial four saved ~159–188 input tokens per reply and preserved
most requested behavior; remaining reproduced critical regressions:
group addressed fear answer repeated an earlier line, continuity
Kaya claimed she told the key fact (actually Mart), and directed
the why-question to the wrong recipient. No production prompt change.
Current acceptance audit updated in `docs/recovery/ACCEPTANCE.md`.

Latest independent blind review frozen46 completed, original and
reconciled anonymous review retained under `quality-blind-final-46`.
Reconciled means at least both comparators on each measured dimension,
but single answer/weak pronouns and unsupported premise flagged; no
zero-critical-failure claim. A further targeted direct-question replay
(`direct-question-replay/report.json`, all three actual local calls)
was rejected: single motive more explicit but pronouns remained wrong,
group invented Kor's reaction, continuity falsely claimed Kor placed
the player's key. Keep existing production prompt.

Current implementation/test audit is `docs/recovery/ACCEPTANCE.md`.
All currently runnable isolated validation completed; precise generic
maintenance lease and optional Core transport-ready task contract
decisions were requested again. No unapproved contract implementation,
no publication guard relaxation, no user data modification. Actual
critical discovery overlap remains reproducible; 500ms and matched ST
combined-cost gates remain unmet.


2026-12-04 — User approved generic Core changes and the maintenance
barrier; checkpoint commits rtwKit `9cb90ff`, Core `979a42a` (no push).
Kit pre-commit full gate exit0; Core checkpoint test failure isolated to
`declared_instance_links_rebind_on_export_import_without_rewriting_other_strings`
(123 host tests passed, one failed). The new reader cache was dropped
after the writer, preventing final SQLite WAL checkpoint before template
packing. Reorder fields so idle reader closes before writer; exact test
rerun exit0 `/tmp/rintawa-template-rebind-after.log` (1 passed).

Frozen48 build exit0 `iteration-48/{build.log,digests.txt,kit}`. Native
execution32 + discovery6 tests exit0 `/tmp/maintenance-tests.log`; bridge
86 tests exit0 `/tmp/maintenance-bridge.log`; typecheck exit0, WASM Clippy
and template checks passed. Selected generic Execution maintenance lease
serializes automatic Scene mutation with foreground run admission, without
holding the lease during inference. Existing publication guard unchanged.
Original overlap browser reproduction rerun unchanged with frozen48:
`iteration-48-discovery-overlap/browser-run.exit` 0,
`journey-LtVhSM/results.json` and browser log. Foreground HTTP generation
commits while analysis overlaps, then native NPC/location attach; NPC
independent response, dedup, Keep/retire and disable all pass. Prior frozen41
identical race was exit1/stale-context. Unknown owner write still has explicit
bounded reconciliation/expiry; final revalidation remains mandatory.

Transport-ready Core candidate frozen49 (same source as frozen48 plus
SDK opt-in calls and generic SQLite close-order fix). Core build/Clippy
exit0, 172 Extension Engine unit tests, 124 Host unit tests exit0
`/tmp/rintawa-pump-all-tests.log`, `/tmp/rintawa-pump-host-tests.log`.
Real local transport tests cover exact activation/scope, queue check-out,
terminal reply, contention; scheduler test covers old periodic tasks,
unchanged edge/no spin, second handle, fallback due time, ACL/quota/stop.
Frozen artifacts `iteration-49/{core-binary,core-digest.txt,kit,digests.txt}`.
Sequential 20+20 browser controls, same deterministic fixture and trace
configuration (`RTWKIT_RECOVERY_HOST_LOG=info,rintawa_runtime_timing=trace,
rintawa_transport_timing=trace,rintawa_world_data_timing=trace`):
`iteration-49-pump-before/journey-ehf6OT` (frozen48 old Core),
`iteration-49-pump-after/journey-do6mA6` (frozen49 new Core), both exit0.
Budget p95 preHTTP 1611→1279ms (-20.6%), paint201→187ms, ready4063→3660ms;
median preHTTP1377→1028ms, public bytes unchanged (4952.5 median),
20/20 public calls, Memory4/4, discovery5/5. Core whole-tree sampled lower
bound CPU53→55s over 72.002→64s (fraction0.736→0.859), p95 RSS275624→276964KiB;
coarse one-second resolution, small total cost tradeoff for faster delivery.
Matched public-window directed routes1308→1265, median owner wait6.242→2.425ms,
caller wait5.843→2.520ms, full11.859→7.736ms. Raw metrics, budgets,
core timing and world-data timing saved beside journeys. Candidate retained;
500ms target remains unmet. Full integrated long/fault and actual quality
regression outstanding.

Frozen49 complete integrated deterministic 200-turn/fault browser run
`iteration-49-long/journey-Q4bXFk`, exit0, budgets exit0: 401 historical
messages exact after reload/pagination, streamed turns without duplicate
previews, 429/unavailable/malformed/interruption, Stop/Regenerate and
reload/resume passed. p95 preHTTP1288ms, first chunk→paint187ms, ready3629ms;
50 memory and 50 discovery automatic calls. Further observed Chat callback
cost: frozen49 traced 20-turn public windows total Chat WASM callback3841ms.
Owner-local `page`, `source::window` and `list_conversations` repeatedly
serialized previously collected rows to check each new row against the
64KiB bound. Next candidate uses exact once-reserved envelope size plus
encoded each-row bytes and comma, including full canonical cursor, exact
recent head, source final true/false byte difference. Reuse already read
conversation scan data rather than redundant per-row snapshot. No schema,
wire, contents, cursor or bound changes; native Chat24 tests exit0, including
exact escaped/Unicode envelope equality and final page at exact byte cap
(`/tmp/chat-page-budget-tests.log`). Browser before/after pending.

Frozen50 changes only `chat.rtw` and embedding `TextRoleplay.rtw` by
SHA-256 comparison with frozen49. First WASM check detected ambiguous
Vec member types; added explicit `Vec<Value>`, final WASM Clippy/build
exit0. Native Chat24 tests pass. Sequential traced browser 20-turn
control `iteration-50-page-control/journey-Of9RTl` exit0, same frozen49
Core and deterministic fixture as `iteration-49-pump-after`. p95 preHTTP
1279→1026ms, median1028→873.5ms, paint187→145ms, ready3660→3290ms.
Chat callback sum3841.340→1438.590ms (-62.6%), p9515.479→7.077ms;
Core tree lower-bound CPU55→52s, RSS276964→276668KiB p95. Median public
request bytes4952.5 both, same 20 public/4 memory/5 discovery requests.
Candidate retained; still need latest full long/fault and paired quality
regressions. Exact metrics saved beside frozen50 journey.

Guard-only prompt candidate diagnostic: eight exact frozen46 public output
requests replayed on pinned local Qwen, no real user card or external API.
`guard-only-prompt-replay/{replay.py,report.json,replay.log,exit-status}`
exit0; input5979→5460, output280→296, total6259→5756 (-8.0%). Candidate
retains all structured story data but shortens fixed system/actor and
direction wording. Rejected: continuity first response attributes the
player's key report to Kor, other weak unsupported premises/pronouns.
No production prompt change; cost target still open.

Frozen50 third-contributor + overlap combined browser exit0
`iteration-50-third-contributor/journey-EUlDEQ`; fixture uses exact
old Relic guest `iteration-41/fixture/kit/relic-fixture.rtw` backend bytes
(no new pump import), rebuilt embedding only. Old periodic guest works
with new Core and stock opt-in pumps. Model analysis overlaps foreground
reply successfully, all three independent native entities and generic
Scene memberships, source opens attributed Chat message, Mira independent
reply, dedup/Keep/retire and automatic disable pass. No change to observer
for third kind. This is the joint real-browser interoperability and
concurrency control; no private card or real provider call.

Native history-role-only prompt candidate `native-history-only-replay/`:
all eight exact local calls exit0, unchanged context/guards and current
response; only historical rows become native own-assistant/other-labelled
user messages. Input5979→5784, output280→223. Rejected: Kaya claims her
own key report in continuity; single invents Kor reaction, group direct
answer repeats addressed-other pattern. No production prompt change.
Latest exact private Mushoku PNG import-only browser
`iteration-50-mushoku/journey-42826u` exit0: card import, reviewed
unsupported metadata, world rail art + narrator portrait, Start story
without manual setup. No inference or transcript capture.

Frozen50 long journey `iteration-50-long/journey-4DXIFS` exit1 after
200 streamed turns and exact 401-message reload/pagination passed.
The first immediate Continue after mock 429 arrived *inside* the 1s
Retry-After window due to reduced pre-HTTP latency; no second HTTP
request was sent. This is correct provider cooldown behavior, but the
old recovery assertion accidentally relied on slow preparation. The
new local rejection code `provider-cooldown` makes the user-visible
notice explicitly state no new external request. Fault fixture now
records the actual Retry-After, waits from terminal observation, while
the separate deliberate 8s early-Continue test still asserts zero
request and exact transcript before expiry. Subsequent revalidation
pending.

Next isolated latency candidate: Execution cached exact encoded bytes
for each terminal CallResult, aggregate results and progress deque,
computed at mutation time. Keep all retained/progress bounds, checks
and serialization semantics; no contract change. Native Execution33
tests pass, including exact-reference accounting and escaped-byte
eviction/terminal cleanup `/tmp/execution-retained-cache-tests.log`.

Frozen51 build exit0, digest delta vs50 only AI Provider, Chat,
Execution and embedding TextRoleplay. WASM Clippy and browser/domain
86 native JS tests pass. Exact retained accounting test covers completed,
denied, unknown and cancelled call lifecycles (Execution33). Actual
8s Retry-After run `iteration-51-cooldown/journey-Wd3yiI` exit0 verifies
local cooldown notice explicitly says no new request sent, no duplicate
HTTP/committed user message, explicit post-expiry success. Full short
fault/race suite `iteration-51-fault-race/journey-7T4RIv` exit0: 429,503,
malformed/interruption, Stop/Regenerate, reload, double Send and early
Stop all pass. Latest 200-turn full frozen51 rerun remains needed;
frozen50 passed 200/history but failed unintentional early 429 retry.

Frozen51 retained-cache 20-turn control exit0 but interim budget exit1
(`iteration-51-retained-control/journey-SUY0WK`): p95 preHTTP1026→1012,
median873.5→864.5, ready3290→3180ms, Execution callback sum2268.692→2227.329ms
(-1.8%, comparable counts), one paint outlier403ms (turn9; next largest189).
Core CPU52→51s/RSS near unchanged. Too little improvement to justify
additional manually maintained state; reject retained-cache variant,
restore runner and runner tests exactly to checkpoint (maintenance
barrier remains). Raw patch retained at `iteration-51/rejected-retained-cache.patch`.
Keep cooldown distinction and Retry-After fixture fixes, proven by
frozen51 short fault/8s controls. Next frozen52 expected delta from50
only AI Provider/Chat/embedding template.

Frozen52 final retained-cache rejection build exit0; artifact delta from50
only AI Provider, Chat and template. New real-defaults browser mode runs
all inference through pinned local Qwen (no private user card).
`iteration-52-real-defaults/journey-BKDv2A` exit0, four user actions,
actors Kaya/Kor then Kaya then Kor then Kaya/Kor, all stock observers
active. Actual public6 calls 5322+224=5546 tokens; joint discovery1
477+66=543; private psychology3 4343+1239=5582. Public turn HTTP
preparation824/911/813/1123ms, first visible16.286/25.045/14.474/78.464s,
ready32.629/29.126/20.451/148.273s. Last two public first-provider-content
77.135/64.356s overlapped 62.5s narrator and then 49.5s Kor plus16.8s
Kaya analysis respectively. This is actual user-facing background
contention, despite zero errors and exact structural actor replies.
Observed inter-public HTTP gaps602–1653ms. New generic inference
background admission capability spec `docs/specs/inference-scheduling.md`,
stock auto observers use explicitly granted `generate-background`,
manual/public retain `generate`. One background per connection, adaptive
quiet preference, bounded fairness, reserve interactive slot, exact
not-started-only deferral retry; no preemption/replay or Core domain
coupling. Native provider18/execution-contract14, four affected WASM
Clippy and template tests pass; actual matched browser control pending.

Frozen53 actual stock-background scheduling A/B on the same pinned local
model and four exact group actions, sequential, both exit0:
`iteration-52-real-defaults/journey-BKDv2A` →
`iteration-53-real-defaults/journey-aG932O`; raw `comparison.json` beside
candidate. All six public outputs **identical text and actor**; public
5322+224 tokens unchanged. All 3 Memory + 1 discovery calls complete
(4343+1278 vs4343+1239, 477+66 unchanged). All six public HTTP intervals
now have zero overlap with background vs three overlapping before.
Turn4 first visible78.464→15.802s (-79.9%), ready148.273→35.827s (-75.8%);
turn2 ready29.126→17.446s. Public provider sum223.489→99.432s; raw
first-content deltas77.135/64.356→14.707/14.849s last exchange. This
removes local upstream queue contention, not model compute latency or
public tokens. Other user timing patterns can still overlap one
already-admitted background request. Retain candidate provisionally
subject to long memory/200-turn/overlap regressions.

Frozen53 long range Memory stress `iteration-53-memory-stress/journey-vhA2aE`
exit0: 60 mock turns + actual recall at61, 15 analysis and 15 discovery
requests, actual extraction at37 (1212+286 tokens) of remembered fact
turn36, actual later recall1625+14 tokens exact blue cup/windowsill.
Middle recollection survives public32/recent8/cognition replacement;
authored archive edit/suppress/no extra public calls pass. Adaptive
background admission did not reduce required fast-provider observation
cadence in this fixture. Candidate retained; full latest long/fault
regression and latest third-owner overlap pending.

Frozen53 final integrated long `iteration-53-long/journey-bYq9Oo`
exit0 and regression budgets exit0: 200 streamed turns, 401 exact after
reload/pagination, 429/503/malformed/interruption, Stop/Regenerate, reload,
double Send and early Stop all pass. p95 preHTTP1012ms, paint177ms,
ready3189ms; automatic Memory50 + discovery50, zero browser/resource
errors. Latest joint old-WIT third contributor / background overlap
`iteration-53-third-contributor/journey-8aovtF` exit0; all native records,
scene membership, user-visible original source, independent NPC, Keep,
retire and disable pass. This retains the new background scheduler.
Nested Rust target outputs are now ignored by Git/source fingerprint
(`git check-ignore examples/execution-counter/target/debug`), avoiding
unrelated 420MB generated example build churn on local launcher.

Next latency diagnostic: native coalesced transport-ready wake signal
(reference `transport-ready-task-pump.md` refinement), same frozen53 Kit
on old/new Core; no guest API or new thread.

Native coalesced wake candidate Core54: extension-engine174 native tests
(including actual queue/terminal wake and coalescence) pass; Core Clippy
and build exit0. Same frozen53 Kit sequential traced 20+20 controls
`iteration-54-wake-before/journey-pokUW1` vs
`iteration-54-wake-after/journey-E2UXvx`, both browser/budget exit0.
Median preHTTP937→842.5ms, p951059→1063ms, paint195→183, ready3332→3284ms;
Core CPU52→55s, RSS276024→286076KiB; matched median owner/caller2.404/2.419
→1.999/2.009ms. No meaningful p95 improvement to justify extra native
API/event-loop state and higher resources. Reject experiment, retain
Core49 transport pump and SQLite. Exact rollback patch `/tmp/rintawa-reject-native-wake.patch`
passes `git apply --check`, forward rejected diff retained in
`iteration-54/rejected-native-wake.patch`. Auto-review rejected applying
external Core rollback over concern about uncommitted changes; specific
user approval requested, continue unrelated checks on accepted Core49.

Further exact local quality/cost replays, all diagnostic only (no product
prompt mutation): explicit trusted player name direct-answer candidate
3 old + 5 current/reference outputs (`direct-addressee-{name,latest}-replay`)
failed current group addressee and single pronouns; simple fact wrappers
only `facts-projection-only-replay` eight outputs 6259→5884 tokens but
invented Kor trembling/reaction and continuity source concern;
`current-response-role-replay` ten outputs combining currentResponse with
final system instruction improved latest group addressee but invented
Kor reaction in single and incoherent group reference. Reject all;
retain exact production prompt and public same-model token gate remains open.

Narrator-only preset omission diagnostic ten exact local output requests
8204→7365 tokens (`narrator-role-context-only-replay`), but generated
unsupported Kor trembling and wrong key source / recipient, rejected.
Current frozen53 actual paired public-only rerun all three exit0:
`iteration-53-paired-single/journey-dgEGUj` (740 /1 call),
`iteration-53-paired-group/journey-3XkfNv` (2337 /3),
`iteration-53-paired-continuity/journey-wlQZUi` (3686 /5). All three
transcript JSON arrays **exactly identical** to frozen46, all interim
scene budgets pass; prior independent anonymous ratings apply to the
identical texts without claiming new rater evidence. Combined6763 vs
ST4784/SoW89115 remains unresolved ST gate. Full Kit scripts/check.sh
exit0 `iteration-53-full-check/check.log`; WASM discovery separately
checked. Next small UI optimization parallelizes independent ID
allocation with exact player role/profile lookup before append. No
change to conversation guard, profile name authority or execution config.

Frozen55 UI send parallelism matched 20-turn control
`iteration-55-ui-send-control/journey-4k602h` exit0, all 20 exact visible
commits. Compared with frozen53 `iteration-54-wake-before/journey-pokUW1`:
pre-HTTP p95 1059→1006 ms, median 937→927, paint 195→184, ready
3332→3334, CPU 52→56 s. No material end-to-end improvement; removed
the experimental parallel allocation and retained sequential authoritative
player lookup, with maintenance and Stop changes intact.

Frozen53 five-turn browser trace `iteration-56-bridge-trace/journey-Elzmjv`
exit0. Across five turns 234 begin-query calls, 224 terminal
ready polls for plain queries plus 8 sourced ready polls and 8 pending
plain polls (turn boundary attribution includes operations begun in the
preceding turn). Typical begin and terminal poll round trip 19–22 ms;
turn 2 append committed before ~261 ms and Execution begin at ~343 ms.
The proposed separate wait-for-ready RPC would remove only rare pending
polls; it cannot avoid the mandatory begin/poll pair. Combining admission
and observation would require a separately specified bounded deferred RPC
and preserve unknown-effect semantics, not a quick polling tweak. No
transport protocol change made on this evidence.

Explicit system-role anchor replay `direct-role-system-anchor-replay/report.json`
ran five pinned local model requests, exit0. It still addresses Kor rather
than Mart in both group turn-2 cases, adds speculative key/danger prose in
continuity, and retains wrong pronouns in single. No production change.
The direct addressee failure is not solved by repeating the selected
identity or addressee in the system text.

## User-requested installation checkpoint (goal paused)

The rejected Core native-wake experiment was removed, retaining exactly the
cooperative transport-ready pump and SQLite reader-close ordering fix.
`cargo test --locked -p rintawa-extension-engine -p rintawa-host` exit0:
414 tests passed, 3 ignored (raw /tmp/rintawa-final-install-core-tests.log).
The actual local launcher rejected the new stock template shape in its
catalog recognizer because World Discovery was absent from the allowed
stock slots; corrected recognition and the archive regression test (6 pass).
`~/.local/bin/rintawa run --once` exit0, all 17 packages and current
Text Roleplay installed in the actual local Home. Independently matched
artifact SHA-256 for all 18 files, all 15 enabled components and embedded
Web Runtime; exactly one current stock template remains in the catalog.
Previous stock bytes archived, existing World composition artifact
selections refreshed, no user World data migration.
Installed-artifact browser smoke `final-installed-smoke/journey-sOnITg`
exit0 (three exact visible streamed replies without duplicate previews).
Exact requested Mushoku PNG import-only
`final-installed-mushoku/journey-j6FvSW` exit0, including metadata review,
Start story, cover in World rail and narrator portrait, zero inference
requests and no private transcript/screenshots captured. These final
short smoke runs are not fresh performance benchmarks. Goal remains
paused and outstanding latency/cost/quality gates remain open.
