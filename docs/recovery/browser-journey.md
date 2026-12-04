# Browser product-recovery benchmark

Run against a prebuilt kit with its matching compiled Core binary (not the development launcher, which rebuilds the kit). The browser driver operates the visible application, including the real native file input and consent dialogs. The only provisioning commands install the baseline packages, grant baseline host-component rights, and install the stock world template; no domain-owner RPCs are used. The browser and Rintawa use a fresh isolated home. Never use a paid provider for this benchmark.

```sh
RINTAWA_BINARY="$PWD/../rintawa/target/debug/rintawa" \
RTWKIT_SMOKE_ARTIFACTS="$PWD/target/local-kit" \
RTWKIT_EVIDENCE_ROOT="$PWD/target/test-evidence/product-recovery" \
node scripts/product-recovery-browser.mjs
```

Set `RTWKIT_RECOVERY_TURNS=200` for the long-session scenario. The default is three normal streamed turns, followed by rate-limit, unavailable, malformed and interrupted provider response recovery, cancellation, regeneration and reload. The synthetic OpenAI-compatible loopback mock never contacts an external service. The marker responses are original, deterministic test text; they test mechanics, not narrative quality. An output request delays its first chunk by 200 ms, then delays completion by another 1500 ms so that streaming can be directly observed.

The run emits screenshots, synthetic card, `results.json`, and host/Chromium logs in a unique evidence directory. `results.json` records the time the send interaction begins, output text first appears live, and the composer becomes enabled, along with per-request start, first chunk and close timestamps. Request/response byte counts measure HTTP message bodies, not framing or transport overhead. Usage fields are deliberately synthetic estimates, **not** a model tokenizer or actual paid-provider accounting. The raw synthetic prompts allow context-by-subsystem inspection. Linux process samples cover the Core and Chromium parent only, not renderer processes; CPU is the process lifetime average and RSS is KiB.

Compare timing only between equivalent Core build modes, dependencies, artifact revisions, machine conditions, and mock delays. Freeze the artifacts and record their SHA-256 hashes before performance changes. Compare ordinary turns separately from injected failure scenarios; the latter are reliability checks.

### Frozen first baseline (2026-12-02)

Evidence: `target/test-evidence/product-recovery/baseline/journey-Hest5X/` and `baseline/artifact-sha256.txt` (frozen kit and Core hash). Matching debug Core; release Core was stale and rejected `credential-manage` at installation. Initial fixture selector for provider health used old wording and was corrected to “Models loaded.”

| Turn | Send → first HTTP (ms) | HTTP → first chunk (ms) | Send → first visible text (ms) | Send → composer ready (ms) | POST body (bytes) | Synthetic input tokens (byte/4) |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 3655 | 201 | 4012 | 8173 | 4646 | 1117 |
| 2 | 3505 | 200 | 3849 | 7996 | 4937 | 1190 |
| 3 | 3650 | 201 | 4036 | 8245 | 5228 | 1263 |

Each of the three ordinary turns made one completion request. The mock returned 369 HTTP response-body bytes, synthetic completion 15 tokens and cache hits zero. Provider stream duration was 1701–1702 ms. The Core therefore spent roughly 3.5–3.7 s before the first HTTP call and 2.8–2.9 s after the provider stream ended before the composer became ready. Core RSS on normal turns was 303,968–304,276 KiB; this is a debug build, not a release measurement. Provider setup stage took 6.9 s, new-world/import/start stage 33.4 s. Four injected failure scenarios visibly reported an error and recovered with Continue; the interrupted stream saved its known prefix. No browser runtime or resource errors were recorded. Cancellation saved the visible prefix but the mock HTTP connection remained open until cleanup; the UI confirmed Stop after ~2 s from first text. The initial run's generic Regenerate click resulted in owner `regeneration-unavailable`; a scoped last-message interaction is required to distinguish product failure from a hidden-details selector bug.

Set `RTWKIT_RECOVERY_RACE=1` to include rapid double-Send and early-Stop checks after the resumed turn. These checks require exactly one visible user message and one public inference for the double submission, and no late public reply after the early Stop. Set `RTWKIT_RECOVERY_SCENARIO=cancel-only` for the narrower isolated regeneration reproduction without unrelated provider fault injections.

The 200-turn path reloads after the ordinary turns, traverses visible history
pagination, and checks all 401 opening/user/reply messages in exact order before
running further fault scenarios. Every ten ordinary turns writes a lightweight
progress checkpoint. This is stronger persistence coverage than checking the
last message alone; it does not constitute a passed 200-turn run until the final
results artifact and exit status confirm success.
