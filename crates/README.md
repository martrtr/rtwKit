# Reusable libraries

- `tavern-format`: bounded external Tavern V2/V3 JSON/PNG decoding and portrait sanitization, used by the Tavern setup adapter.
- `domain-operations`: bounded activation-owned operation outcomes and transport cleanup.
- `execution-contracts`: provider-neutral execution, context, policy and owner admission protocols.
- `narrative-policy` / `narrative-direction`: policy state machine, prompt assembly and speaker selection.
- `package-manager`: registry validation, catalog merging and dependency solving.
- `inference-contracts`: bounded provider-neutral inference envelopes and codecs.
- `ai-provider`: OpenAI-compatible request/SSE parsing and model inventory parsing.

Libraries are build-time dependencies; `packages/` contains the installed extensions.
Tavern compatibility belongs only to the import boundary, never the native Character runtime.
