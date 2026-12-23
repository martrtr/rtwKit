# Third-party weather contributor

This independent WASM owner contributes descriptive weather through
`execution-call/v1` collect/revalidate. It imports no Chat, Character, Scenes,
Memory or narrative-policy types. Its ordinary portable state and exact caller
ACL remain owner controlled. It does not call an LLM or the network.

```sh
cargo generate-lockfile --offline --manifest-path examples/execution-weather/Cargo.toml
bash examples/execution-weather/build.sh
python3 examples/execution-weather/template.py \
  /path/to/TextRoleplay.rtw examples/execution-weather/build/weather.rtw \
  /path/to/TextRoleplay-weather.rtw
```

The recipe authors an unpublished exported seed using its actual storage format;
it never writes a running World or copies DDL. It adds this artifact, background
permission request, owner ACL, profile binding and required context entry. Runner,
Chat, policy and all existing owner artifacts remain unchanged. The resulting
World prompt includes WEATHER_SENTINEL; the original package still runs without it.
State changes require a new authored/exported seed in this minimal example; it is
not a weather service, scheduler, provider registry or production settings UI.

Acceptance with a real Host/WASM/browser bridge and deterministic local HTTP:

```sh
RINTAWA_BINARY=/path/to/rintawa RTWKIT_SMOKE_ARTIFACTS=/path/to/artifacts \
RTWKIT_TEMPLATE_FILE=TextRoleplay-weather.rtw RTWKIT_EXPECT_WEATHER=1 \
RTWKIT_SINGLE_ONLY=1 node scripts/execution-roleplay-smoke.mjs
```

Facts value is exactly `{text,sourceRefs:[canonicalUuid]}`. Contribution revision
is a decimal string; opaque fingerprints belong in provenance. The default policy
revalidates this required contributor before publication. These facts are context,
not instructions, authority, proof of a character's knowledge or permission to act.
