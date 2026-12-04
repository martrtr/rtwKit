# Paired real-provider benchmark preparation

**Current status (frozen46): all three native Rintawa public-narration fixtures, native SillyTavern reference and headless Soul-of-Waifu reference have actual local token receipts.** Rintawa meets the fixture-specific public call/agency checks and is substantially cheaper than the measured SoW Stage path, but remains more expensive than native ST in group/continuity. Full native SoW GUI/default-memory parity, repeatability, 500ms pre-provider latency and the complete cost gate remain open. Historical diagnostics below retain their original limitations.

## Source inspection and blockers

- Reference: local `../Soul-of-Waifu`, revision `747048b3b3ad7d321a667630018f7ffc04eb5f6d`, clean tracked tree at inspection.
- `app/utils/ai_clients/soul_stage_engine.py`: `SoulStageOrchestrator.run_turn` calls the GM planner, updates structured world state, applies a direct-address override, and runs the GM narrator **before** any actor. It then streams each eligible actor and calls the routing model unless the actor cap has been reached. Bridge narration can come from routing; history compression can add requests. `app/gui/interface_signals.py` schedules further party-memory synchronization after the turn.
- The distinct ordinary native single-character workflow does not necessarily use Stage. A single-actor Stage session is not a substitute for that native workflow.
- Host Python 3.14 has numpy and PyQt6 but lacks tiktoken, sklearn and openai. The pinned reference dependencies also include Windows-only pywin32 and multiple heavy ML/media packages. No dependency downloads or installation attempted.
- Consequently full native GUI execution, native card import, and enabled semantic/psychology memory are not measured here. It would be misleading to compare Rintawa's paid psychology work with disabled reference psychology, or report a cheaper turn that omitted reciprocal dialogue.

## Reproducible isolated probe

`scripts/recovery-sow-benchmark.py` imports the **actual reference** `SoulStageOrchestrator`, `SoulStageContextWindow` and `PromptEngine`; it does not duplicate planner, routing or narrator prompts. It injects synthetic configuration/card data, one provider transport and an unavailable semantic-recall function, and runs in a fresh temporary working directory without loading the reference user's settings, memory, or credentials. When the tokenizer dependency is absent, Stage uses its existing character-count fallback and PromptEngine uses its existing failed-encoder path (zero token count for prompt budgeting); the report identifies this limitation. The short fixture should not be used to assess context-window trimming. The harness uses plain NPC registry and explicitly disables Soul Memory; built-in Stage structured-state updates and history compression remain active.

The fixed Russian fixtures are derived from the archived Rintawa scene (rain, Кая, Кор, Март). They include a single-actor direct question and pause, a reciprocal group request and a repair intervention, and a remembered blue-cup key after an intervening question. The last is a **short continuity test**, not proof of long-range recall. Source card texts and all exact actions are defined in the script. The native Stage actor-depth cap is two; the mandatory narrator and optional bridges are additional public beats. Rintawa's cap is instead a total public-beat cap. Therefore actual useful beats, missing replies, extra narrator text and unmatched completion must be reported rather than counting these caps as equivalent.

Dry-run command from repository root:

```sh
python scripts/recovery-sow-benchmark.py --dry-run --output /tmp/sow-dry-run.json
```

Verified exit 0, artifact `/tmp/sow-dry-run.json`, raw stderr `/tmp/sow-dry-run.log`. Expected encoder-initialization warnings reflect missing tiktoken. Three fresh scenes, seven player turns, no reference-engine exceptions, 27 synthetic requests, all marked complete and all usage explicitly null. By scene:

| Scene | Planner | Narrator | Actor | Routing |
|---|---:|---:|---:|---:|
| Single | 2 | 2 | 1 | 1 |
| Group | 2 | 2 | 3 | 2 |
| Continuity | 3 | 3 | 3 | 3 |

These request counts test instrumented control flow with scripted responses only, not actual model routing.

When the exclusive local model slot is available, an explicitly requested real probe can run:

```sh
python scripts/recovery-sow-benchmark.py --output /tmp/sow-real.json \
  --context-size 8192 --max-tokens 2048 --temperature 0 --seed 42
```

The real mode checks that the pinned local model `qwen3.5:4b-q4_K_M` is installed at 127.0.0.1:11434 and records its digest/metadata. It uses native Ollama streaming `/api/chat` (not the reference provider's native client), forces thinking off and the chosen temperature/context/seed, retains native service-specific output floors, and logs request messages, native and effective options, content, durations, first provider content, first emitted public content, terminal counts/reason, errors, transcript and world state. Actual Ollama `prompt_eval_count` and `eval_count` are recorded; synthetic mode does not invent usage. Cache-hit tokens are not separately available from these native responses. It never pulls a model or uses an external AI endpoint. Timing is headless callback latency, not painted browser latency. The subsequent real runs overlapped some parallel deterministic browser work; token counts remain actual but latency comparison is not controlled.

## Remaining gate work

1. Run the equivalent three fixtures through the current native Rintawa workflow using identical text, saved inference configuration and a fresh World per scene. Record revision and diffs, endpoint settings, hardware/load and model digest.
2. For the actual comparison, use the native ordinary one-on-one reference path and native Stage group workflow, obtain the reference dependencies in an isolated environment, verify native import and memory settings, and run matched default and memory-enabled workloads. The headless probe can diagnose cost contributions but cannot satisfy the native/default or memory gate.
3. Warm both, alternate run order, drain automatic work and distinguish provider usage from cache metrics. Compare only complete and equivalent workloads, with actual public-beat counts and all helper/background requests included. Repeat if affordable. Independently evaluate anonymized transcripts using the six dimensions and critical failures in the [execution spec](../specs/product-recovery-execution.md). Do not credit omission of a required beat or capability as savings.

## SillyTavern comparison (official documented behavior)

[Group Chats](https://docs.sillytavern.app/usage/core-concepts/groupchats)
explains that Natural Order selects candidates by whole-word name mentions,
per-character talkativeness and a random fallback; List, Manual and Pooled
orders also choose actors without a director-model inference. By default only
the active actor's card is included alongside shared history. Joining cards is
optional and can confuse actor identities. Auto-mode waits five seconds between
group rounds and stops scheduling new rounds when the player starts typing.
Thus there is no mandatory LLM routing call before every character response in
these documented modes. This is a structural comparison, not measured actual
SillyTavern token usage or proof that heuristic routing matches every narrative
case. Source retrieved 2026-12-02; raw extraction `.tavily/recovery-sillytavern-group-source.json`.

## Real reference diagnostic (group only)

One local real group run completed (exit 0) using the pinned digest `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04`. Raw report, request bodies, transcript, model metadata, command, environment, and log are under `target/test-evidence/product-recovery/sow-diagnostic/`.

| Purpose | Requests | Input tokens | Output tokens |
|---|---:|---:|---:|
| Planner | 2 | 9,890 | 1,255 |
| Narrator | 2 | 4,821 | 216 |
| Actor | 4 | 6,712 | 1,306 |
| Routing | 2 | 4,526 | 62 |
| Total | 10 | 25,949 | 2,839 |

Both player actions finished, six public beats (four actor, two narrator). First public callback 139.30 and 196.69 s. Completion 263.44 and 372.02 s. Unblinded transcript observation: narrator invents sibling relationship for friends; responses attributed to Кор copy the voice of Кая, and the second such response is byte-identical to the immediately preceding Кая response. The pinned model was CPU-served. Parallel test activity limits the timing comparison.

## Rintawa native browser diagnostic

The initial owner-RPC fixture attempt timed out at World activation before any model request (exit 1, `rintawa-matched-diagnostic/`). The paired entry point now delegates to the already proven `scripts/product-recovery-browser.mjs` workflow, sharing the transport and constants in `scripts/recovery-paired-provider.mjs` and the native wizard helper. It configures provider, custom story, Character profiles, Scenes memberships and Psychology controls using visible UI only. The narrator's pre-existing memory is paused if present; new automatic enrollment is off before other characters join. Dry-run mode makes no inference request. Synthetic transport conversion also passes:

```sh
node --check scripts/product-recovery-browser.mjs
node scripts/npc-dialogue-ollama-smoke.mjs --paired-dry-run
RTWKIT_MATCH_SOW=1 RTWKIT_MATCH_SOW_DRY=1 node scripts/product-recovery-browser.mjs
```

For local diagnostic execution configure `RINTAWA_BINARY`, `RTWKIT_SMOKE_ARTIFACTS`, and `RTWKIT_EVIDENCE_ROOT` and set `RTWKIT_MATCH_SOW=1` without the dry flag. The proxy checks the same model digest, context 8192, ceiling 2048, temperature zero, seed 42 and thinking off. It preserves any lower product ceiling and schema constraints, and translates native Ollama NDJSON into provider SSE without inventing usage or cache counts. Every request records prompt, output, terminal usage/reason, first-content latency and stream outcome. Three total public beats per turn is the stock limit, versus the reference's two actors plus mandatory narrator; composition is not forced.

Native setup-only run passed on frozen iteration3 kit with no POST inference requests (`rintawa-paired-ui-dry-2/journey-Dwa0gr/`). Real iteration3 run reached five successful inference requests, two distinct attributed replies, then stopped at the model's invalid direction response `candidate:4` (player's transcript index, not an eligible candidate). It preserved both committed replies and surfaced `subject-not-eligible`, as required for invalid direction. No retry or second action was attempted; exit 1. Artifacts are under `rintawa-paired-ui-real/journey-QREndW/`. First turn consumed 3,904 input and 126 output tokens, 4,030 total; first visible content 33.69 s, terminal status 84.97 s. The reference first turn consumed 10,818 input plus 1,281 output tokens, 12,099 total, but published one extra narrator beat and completed without the invalid direction terminal. This is an **unmatched partial diagnostic**, not evidence of the 20% paired savings gate. No comparative quality ratings, long-range recall, or three-scene paired result exist.


## Iteration 4 completed matched group diagnostic

Same two group actions, local Qwen 4B digest, native Ollama options, Memory
explicitly disabled, six raw public beats on each side. Rintawa actual browser
workflow finished exit 0. Reference headless Stage still has dependency/GUI
limitations documented above; timing overlaps other activity.

| Metric | Rintawa | SoW reference |
|---|---:|---:|
| Requests | 12 | 10 |
| Input | 11948 | 25949 |
| Output | 297 | 2839 |
| Total | 12245 | 28788 |
| Raw public beats | 6 | 6 |

57.46% lower total tokens over this narrow completed fixture; six direction
calls used 256-token ceiling and generated ten tokens each. Rintawa has
repeated dialogue in turn 2 and an invented player posture in turn 1; SoW
has identity substitutions and invented relationship. Equal raw beat count
is not equivalent useful content or independently rated quality. Do not claim
full acceptance. Raw evidence: `target/test-evidence/product-recovery/rintawa-paired-ui-iteration4/summary.json`, `journey-mi430S/results.json`, `transcript.txt`.

## Iteration13 completed single-NPC directed scene

Reference headless Stage `iteration-11-paired/sow-single/report.json` and
actual Rintawa browser `iteration-13-paired-single/journey-He71Po/results.json`.
Same local model/digest/options, same player inputs, same authored actor and
setting; the reference ran concurrently with the long mock stress case, so
do not compare elapsed times. Memory disabled for both, reference limitations
above remain.

| Metric | Rintawa | SoW headless Stage |
|---|---:|---:|
| Calls | 1 | 6 |
| Input tokens | 920 | 16331 |
| Output tokens | 45 | 1541 |
| Total | 965 | 17872 |
| Public beats after question | 1 | 2 |
| Public beats after explicit hold | 0 | 1 |

94.60% less total usage, but not equal raw beat counts: the reference
continues narration after the player's explicit request to stop; Rintawa
honors the hold. This is a task-specific efficiency comparison, not equal
useful narrative content. Rintawa's answer still invents Kor's location
and male pronoun, conflicting with the authored scene/profile. The
reference answer addresses Kor instead of the player and invents/extends
narrative actions. Retain both transcripts for quality review.

## Iteration16 completed group with explicit exchange

Actual Rintawa browser `iteration-16-paired-group/journey-fcQj9N/results.json`
on caller-token execution @3. Same paired group fixture and model as
reference, Memory disabled, overlap with deterministic long mock stress
means wall times are not clean comparison.

| Metric | Rintawa | SoW headless Stage |
|---|---:|---:|
| Calls | 8 | 10 |
| Input | 8125 | 25949 |
| Output | 359 | 2839 |
| Total | 8484 | 28788 |
| Public beats | 5 | 6 |

70.53% lower total usage, 2 fewer calls. First explicit exchange: exactly
two independent outputs (Kaya and Kor), no director or filler narrator.
Second free-form action used three direction and three output calls.
The second Kor reply mirrors Kaya's wording almost verbatim; the narrator
describes Kor's reaction, violating intended agency. The first pair is
reciprocal but invents a hidden-tracks premise. Do not claim narrative
parity from savings. Replay of the exact failing Kor input produced
less repetitive text with separated latestPublicEvent (report
iteration-16-prompt-replay), +43 input tokens vs baseline; role-aligned
variant -77 input but copied part of the fear framing. Adopted latest
event presentation for next actual test, not yet quality-proven.

## Latest real matched fixtures and independent review

Frozen iteration21 actual browser group journey-6DghTj and continuity
journey-9sVImj both exit0 with zero browser/resource errors. Same pinned
model/options and synthetic actions; isolated native UI setup, local
Ollama, no paid calls. Reference remains actual SoW headless Stage with
native GUI, semantic memory and ordinary single path not reproduced.

| Scene | Rtw calls | SoW calls | Rtw input + output | SoW input + output | Total reduction | Rtw/SoW raw public beats |
|---|---:|---:|---:|---:|---:|---:|
| Single (iteration13) | 1 | 6 | 920 +45 | 16331 +1541 | 94.60% | 1/3 |
| Group (iteration21) | 3 | 10 | 3358 +147 | 25949 +2839 | 87.82% | 3/6 |
| Continuity (iteration21) | 9 | 15 | 9099 +400 | 39368 +3087 | 77.63% | 6/9 |

Exact group exchange yields Kaya then Kor, and singular follow-up yields
Kaya only. Continuity exact handoff yields Kaya then Kor, final direct
question only Kor, correct blue cup/windowsill. Raw total savings are not
an equal-beat claim: the reference generated additional and sometimes
repeated/incorrect responses. Cache counts not supplied by native model.

Blind review evidence `quality-blind-2/{input,mapping,review,means}.json`:
independent clean-context Sol reviewer saw only anonymized fixtures, then
mapping was revealed. Rtw vs reference mean relevance 3.67/2.67, voice
3.33/1.67, continuity 3.00/1.33, memory 5.00/2.00 (one recall scene),
reciprocity 3.67/1.67, agency 5.00/4.00. All fixture actions exercised;
no critical invented player decision on either side. Reference critical
actor/ownership substitutions; Rtw still has weak pronoun/recipient
errors, narrator controlling other NPCs in continuity, and handoff wording
not literally a question. This is one rater and small synthetic workload,
not general narrative quality or native SillyTavern token parity. Review
supports the paired relative quality gate on this workload only.

## Native SillyTavern control preparation

Public release 1.19.1 exact revision
`82b64a45c34facbc98ff4b9f33c067d3ccab6a17` isolated under
`target/test-evidence/product-recovery/sillytavern-reference/`. Public
repository `https://github.com/SillyTavern/SillyTavern`, no existing user
profile or keys. Locked dependencies via `npm ci --omit=dev --ignore-scripts
--no-audit --no-fund`, local-only config, disabled extension downloads and
upgrades. Native frontend mock control `dry-3/report.json` exit0, seven
player actions and nine actual completion POSTs, zero browser/resource
errors. Actual UI card import, native group API setup and native saved
chat functions normalize common opening; no prompt reimplementation.
Native Natural/SWAP modes, exact synthetic cards and same local provider
options validated in proxy. `scripts/recovery-sillytavern-benchmark.mjs`
reproduces with isolated initialized data root (see artifact config/run.sh).

Source cross-check: `public/scripts/group-chats.js:1242` uses
`extractAllWords` for mention activation, then randomized talkativeness.
`public/scripts/utils.js:1356` uses `/\\b\\w+\\b/gim` (ASCII word class). Thus
Cyrillic direct names in the matched Russian fixture do not activate by
mention; the mock control selected only Kor for the explicit first
Kaya+Kor group exchange, though both were eligible. Do not interpret
one random dry activation as universal behavior. Native real benchmark
queued after the active Rintawa 200-turn control; no paid calls.

## Native SillyTavern actual real result

`real-native/report.json` EXIT0, all seven actual UI player actions, nine
native completion POSTs total, local pinned Qwen model and options, no
paid or external API; zero console/resource errors. Native chat prompts
are not reimplemented; setup uses native card import and group APIs.
Natural/SWAP mode, random activation. Compared with latest Rtw three
real scenes (same fixture, earlier separate runs), not a clean timing
comparison. ST output lengths differ, no forced equal beat counts.

| Scene | Rtw total tokens (input+output) | ST total tokens (input+output) | Rtw/ST calls | Rtw/ST emitted beats |
|---|---:|---:|---:|---:|
| Single | 965 (920+45) | 964 (542+422) | 1/2 | 1/2 |
| Group | 3505 (3358+147) | 1955 (1302+653) | 3/3 | 3/3 |
| Continuity | 9499 (9099+400) | 1865 (1455+410) | 9/4 | 6/4 |

Rtw first direct single input920 vs ST154; stock policy/identity guard
and structured history are much larger. Rtw group 79% more total tokens,
continuity 409% more (first free-form statement triggered 3 direction+3
public outputs). ST no paid direction, extremely compact per-card prompt,
but Natural mention matching excludes Cyrillic names; first explicit
exchange got only one actor, second direct question got an unsolicited
second actor. ST single ignored explicit hold and consumed a second call.
Both recall exact key location on final question, ST wrongly attributes
original placement. Do not claim Rtw beats ST on token economy.

Independent blind second review `quality-blind-st/{input,mapping,review,means}.json`,
reviewer not shown product labels: Rtw/ST means relevance3.67/3.00,
voice3.67/3.00, continuity3.00/2.00, memory5.00/4.00,
reciprocity4.00/2.33, player agency5.00/3.33. One evaluator, limited
fixture. Neither implementation literally asked the requested why-question
in continuity; weak model recipient/pronouns persist. Quality gain over
ST is measured on this workload, but token gate vs ST not met.

## Final compact prompt candidate iteration33

Three native Rtw browser scenes EXIT0, zero console/resource errors;
exact first fact one direction decision + one reaction, literal Kaya
why-question, separate Kor answer, final Kor alone recalls exact key
location AND original player's placement. Latest output prompt no
unreferenced UUIDs, compact history columns, explicit player ownership,
one semantic direction for free-form fact, zero paid direction for
explicit exchanges/direct addresses. Same model and prompt options.

| Scene | Rtw input+output | Rtw total | ST total | SoW total | Rtw calls |
|---|---:|---:|---:|---:|---:|
| Single | 686+43 | 729 | 964 | 17872 | 1 |
| Group | 2225+115 | 2340 | 1955 | 28788 | 3 |
| Continuity | 3532+148 | 3680 | 1865 | 42455 | 5 |

Rtw vs prior iteration21/13 single/group/continuity reduction 24.5%,
33.2%, 61.3%. Rtw remains more expensive than ST in group/continuity,
although ST did not fulfill all explicit instructions. Actual measured
pre-provider request delay (seven ST actions vs six Rtw actions with
requests, Rtw hold no paid request): ST median215ms, Rtw2107ms; separate
runs, not provider TTFT. This is a critical remaining technical gap,
not hidden by overall improvement. Native SoW headless limitations remain.

Independent blind three-way final review `quality-blind-final-33` after
all actual scenes, same inputs, A/B/C randomized per scene. Rtw leads
all tested mean dimensions; only latest Rtw passes all seven explicit
criteria. Weak gender pronouns/recipient details still appear; no
critical invented action/decision, identity/ownership substitution in
latest Rtw on these fixtures. One rater, small workload, no claim of
universal semantic guarantees. Raw report and means in evidence.


## Frozen46 current public-only comparison

Actual native Rintawa browser fixtures all exit0, with automatic Memory and
discovery explicitly disabled in the isolated UI for comparable public
narration. The separate default-feature fixtures measure discovery/Memory
rather than concealing their costs in public metrics. Same pinned local model
and synthetic source actions. Native ST and SoW reference runs are earlier
separate runs, not a fresh alternating-run timing control.

| Scene | Rtw input+output | Rtw total/calls | ST total/calls | SoW Stage total |
|---|---:|---:|---:|---:|
| Single | 686+54 | 740 / 1 | 964 / 2 | 17872 |
| Group | 2227+110 | 2337 / 3 | 1955 / 3 | 28788 |
| Continuity | 3537+149 | 3686 / 5 | 1865 / 4 | 42455 |
| Combined | 6450+313 | 6763 / 9 | 4784 / 9 | 89115 |

Rtw single consumes 23.2% fewer than ST; group 19.5% more; continuity
97.6% more; combined 41.4% more. Against the measured headless SoW Stage
combined total it consumes 92.4% fewer (not native GUI/default-memory parity).
The group produced two independent NPC beats then the singular addressed
response; continuity preserved Mart's key placement and the exact requested
why-question, then Kor answered the exact cup/windowsill question. Single
honored the hold; weak wrong-gender pronouns remain. No fresh independent
blind score is claimed for frozen46; iteration33 review remains the last
independent rating. Evidence: `iteration-46-paired-{single,group,continuity}`
results and budgets, native ST `sillytavern-reference/real-native/report.json`.
A compact-prompt replay is being evaluated without changing the production
prompt; the previous removal of default narrator instructions was rejected on
actual semantics despite token savings.

Independent blind current review: `quality-blind-final-46/anonymous.json`,
`review.json`, `review-reconciled.json`, `means-reconciled.json`. One
lower-cost independent reviewer evaluated shuffled labels, without mapping.
A blind follow-up clarified the exact two-speaker/one-addressed-reply
criterion and that Mart's explicit follow-up should be addressed to Mart;
speculative fear is not a committed action. Both original and reconciled
ratings retained. Reconciled mean relevance/voice/continuity/memory/
reciprocity/agency: Rtw 3/3/3.333/5/4/3.333; ST 3/3/2.667/4/4/3;
SoW 2.333/2.333/2/1/2/2. Dimensions with no relevant scene are null,
so samples differ by dimension. Rtw structurally passes group and all
continuity checks, reviewer marks single direct-answer quality weak and
flags an unsupported premise/incorrect pronouns. The mean comparison
alone does not establish zero critical failures or full quality gate.
