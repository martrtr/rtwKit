# Character

Character owns one native profile schema for Narrator, player, and ordinary scene actors: `rintawa.character.profile@1`. A profile has a canonical decimal revision, a name, optional immutable `text/plain` CAS references for description and personality, and an optional `image/png` portrait reference. Role assignment belongs to the World and Scenes owners.

The selected provider contract is `rintawa.character@2` at `rintawa/character/v2`. Reads are `get {itemId}`, `list {after?}`, `get-actors {itemIds}`, `list-scene-characters {sceneId,after?,expectedRevision?}` and `describe-editor`. The scene read queries the selected Scenes owner, returns up to 32 native Character labels and portraits, and guards later pages with the scene revision. Writers use `allocate {count}`, `begin-ensure-profile {itemId,profile}`, `begin-update-profile {itemId,expectedRevision,profile}`, and `begin-store-asset {resource}`. A repeated ensure with the same complete revision-zero profile succeeds for the same UUID; a different profile returns `conflicting-initialization`. All mutation operations use `status` and `release`. The asset operation has no item IDs; the immutable reference is the SHA-256 digest, exact size and canonical media type of the submitted bytes.

The Character context provider answers `collect`, `page`, and `revalidate` on `rintawa.execution-call@1`. With `query.phase="candidates"` and one scene ID in `contextRefs`, collect queries the selected Scenes and Narrator owners. It returns a complete cast in pages of 32 with contribution schema `rintawa.context.candidates@1`. Each page carries `{subjects,labels,next,narration:{mode,narratorId}}`. Only active participants other than the player are candidates. Pass its provenance and `next` as `after` to `page`. Any change to the scene, roles, or Character profiles makes the page/revalidation stale. Direction uses compact traits. Output with `query.phase="classic"` includes full descriptions and personalities for the active cast and the player. It guards every supplied profile and role revision. Ordinary output collect gives descriptive facts for the selected subject and player; large text is preserved in CAS but generation fails explicitly when the configured context budget cannot contain it.

Tavern parsing and World setup are owned by separate extensions. The Character catalog offers manual creation and editing. `describe-editor` describes the four native profile fields. World setup edits those fields through the native profile write API. Use contributed detail views for additional data owned by another extension.

Extensions contribute Character tabs at `rintawa/character/detail-views/v1`.
The descriptor contains `{id,label,order,scope:"world"}` and optional `characterRoles`.
When present, the tab needs at least one listed role. Built-in roles are
`player`, `narrator` and `npc`, resolved through the selected roleplay workflow.

Extensions can answer `{method:"list",characterId}` at `rintawa/character/roles/v1`
with `{roles:["example.guild.member"]}`. Use namespaced IDs and return at most
32 roles. Characters merges these roles for the selected character. Filters
control presentation. Each extension still enforces its own permissions.

For a group, supply a nonempty `tabs` array instead of top-level `characterRoles`.
Each entry has its own `id` (unique within the group, lowercase letter then up
to 63 lowercase letters, digits or hyphens), `label`, `order` and optional
`translations` and `characterRoles`. Invalid entries reject the whole group.
Characters orders these alongside other contributions and mounts the selected
view with `{characterId,tabId}`, where `tabId` is the entry ID.

Single tabs receive `{characterId}` on mount and can select another character with
`ui.slot.notify` and `{state:{action:"select-character",characterId}}`.
Switching character or tab closes the mounted view. Profile deletion uses
`begin-delete-profile {itemId,expectedRevision}`. Player and Narrator profiles
are protected. Deletion preserves the item, history and other owners’ records.
