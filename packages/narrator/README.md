# Narrator and World setup

Narrator owns the storyteller configuration and the standard roleplay workflow. The generic execution runner lives in `packages/execution`.

One item N has both `rintawa.character.profile@1` (owned by Character) and `rintawa.narrator.profile@1` (owned by Narrator). The player P uses the same native Character profile. `rintawa.narrator.world@1` on the World service root binds N, P, the initial Chat/Scene C and the story premise. Scenes owns membership; Chat stores immutable messages, speaker snapshots and history. There is no Chat participant cache or special imported Character.

The backend provides `rintawa.narrator@1` at `rintawa/narrator/v1` and `rintawa.roleplay.workflow@2` at `rintawa/roleplay/v2`. Normal New Chat/Fork actions go through the workflow, which prepares a new Scene then asks Chat to create/copy history. Scene copy preserves generic non-Character members too.

The stock template seeds an explicit `draft` setup marker. The setup UI offers custom authoring or a discovered source at `rintawa/world-setup/sources/v1`, then Narrator, story/lore, player and opening editors. Sources convert into native text/JSON assets; gameplay never rereads the external card. Each Character editor consumes the Character owner's field descriptor.

Setup retains an explicit dependency closure of its JSON draft assets in native property data, so portable exports include nested opening/lore text assets. AssetRefs use the existing `browser-v1` serialization declaration. The UI reads a bounded setup summary.

Setup proceeds `draft -> finalizing -> ready`. Finalizing freezes a validated draft and reserves object/message/lore IDs once. Native owner ensure operations are exact and idempotent. Resume repeats those operations with the same IDs, verifies owner reads and publishes a chosen opening once. A partial failure keeps the World non-ready. New roleplay conversations seed the first usable non-group native opening; Chat can request another opening only until its initial greeting is followed by another message. This is recovery of the current format, not migration. Owner commits are separate; no cross-owner atomic snapshot is promised.

Ready permanently closes source import and reapplication in the backend and UI. Native profiles, instructions and lore remain editable. Unknown old Worlds are unsupported; there are no converters, compatibility readers or automatic data deletion.

Narrator context contributes native instructions, post-history directives, examples and story premise. Its capture revalidates its World/profile and the Character names it consumed. Candidate membership comes from Character through Scenes, independently from Chat history, and is revalidated before inference and publication.

Build: `bash packages/narrator/build.sh`. Integration: `scripts/execution-roleplay-smoke.mjs` with a real Core and freshly built artifacts.
