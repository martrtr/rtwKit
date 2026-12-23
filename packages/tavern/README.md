# Tavern World source

Import Character Card V2 (2.0) or V3 (3.x) during World setup. The World keeps
the original file and runs independently of the importer.

- JSON up to 4 MiB, PNG up to 16 MiB. PNG supports `chara` and `ccv3` in
  `tEXt`, `zTXt` and `iTXt`. The decoder prefers V3 and can fall back to V2.
- Portraits use the static PNG without card metadata. Oversized art stays in the original.
- Lore accepts numeric and named positions. Empty entries start disabled.
  The preview flags unsupported settings, limits and unknown macros.
- `{{char}}`, `{{user}}` and `{{original}}` become native tokens. The importer
  never executes card content or fetches remote assets.

## Source API

`rintawa.world-setup.source@1` supports multiple providers at `rintawa/world-setup/sources/v1`.

1. `describe` pairs `extensions` with `mediaTypes` by index. One media type can cover all extensions.
2. `begin-decode` consumes a fresh `{id,size,mediaType,name}` resource and returns a token.
3. Poll `status` until `failed` or `committed` with a JSON draft AssetRef. Call `release`.

The draft contains `narrator`, `scenario`, `openings`, `lore`, `source` and `report`.
Prose uses `text/plain` AssetRefs or null. Show the preview and `report.unsupported`
before finalizing through the owning extensions.
