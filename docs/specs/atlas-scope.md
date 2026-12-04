# World Atlas scope

World Atlas owns native lore entries and location records. A location is an ordinary World object with `rintawa.world-atlas.location@1`, authored through the Atlas service and exposed in its UI and the generic Scenes catalog. Lore keeps its current schema and authoring/selection behavior. Locations are reusable objects; their records do not encode a current scene or cast.

`packages/scenes` alone owns contextual scenes and membership. Its generic catalog may select Atlas locations as members without Atlas knowing the scene identity or storing a parallel association.

Atlas no longer registers `rintawa.world-atlas.scene@1` or `rintawa.world-atlas.at@1`, or accepts `begin-create-scene`, `begin-update-scene`, `begin-move-scene`, `list-scenes`, or `get-scene`. Its editor shows locations and lore only. The remaining location and lore IDs, revision checks, errors and lifecycle stay as currently defined.

No migration, compatibility reader, or data deletion is performed. Existing Worlds containing retired Atlas scene properties are unsupported by the new Atlas owner and remain untouched on disk.

Acceptance: native location create/update tests pass; Atlas-specific scene schemas and service/UI methods are absent; lore tests pass; WASM clippy and TypeScript typecheck pass; Scenes can still discover Atlas locations through its catalog.
