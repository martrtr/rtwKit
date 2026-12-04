# From World storage to the interface

Core stores items and properties. Feature owners interpret them as characters,
locations or conversations; browser panels use their APIs. The trace below follows
a mutation through the owner and back to the view.

```mermaid
sequenceDiagram
    actor User
    participant Panel as Feature panel
    participant Bridge as Browser bridge
    participant Owner as Feature owner
    participant Core as World runtime
    participant DB as SQLite
    User->>Panel: Edit object
    Panel->>Bridge: Owner operation
    Bridge->>Owner: Scoped request
    Owner->>Core: Submit command
    Core->>Owner: Evaluate with scoped snapshot
    Owner-->>Core: Proposed transaction
    Core->>DB: Validate and commit
    DB-->>Core: Result
    Core-->>Owner: Command outcome
    Owner-->>Bridge: Operation result
    Bridge-->>Panel: Result
    Panel->>Bridge: Read updated owner view
```

## Storage vocabulary

[The DDL](https://github.com/martrtr/rintawa/blob/main/crates/storage/src/sqlite/schema.rs) defines:

| Table | Meaning |
| --- | --- |
| world | One World identity and manifest |
| items | Object items and relation items, with subject/object endpoints |
| property_registry | Named versioned property schemas |
| properties | One current value per item/property name, with its schema version |

There is no `characters`, `chats`, `locations` or separate `relations` table.
Those concepts are identified by owner property keys. UUIDs establish identity;
display names are not keys. A relation's presence does not grant access to the
properties of its endpoints.

## Traced objects

| Object | Stored identity and owner | Read path and UI | Mutation invariant |
| --- | --- | --- | --- |
| World | World database plus Host metadata/composition | [HostHome::list_worlds](https://github.com/martrtr/rintawa/blob/main/crates/host/src/lib.rs) → world-sessions → [Home](../../packages/web-ui/src/Home.tsx) / [App](../../packages/web-ui/src/App.tsx) | Host lifecycle/admin operations; selecting a panel does not change ownership |
| Character, including the player and Narrator | Object with `rintawa.character.profile@1` and asset references | [Character owner](../../packages/character/src/wasm.rs) → `rintawa/character/v2` → [Character UI](../../packages/character/src/main.tsx) | One native profile contract for every actor; Character owns authoring and scene cast |
| Narrator configuration | World role binding `rintawa.narrator.world@1` and profile on the Narrator's Character item | [Narrator owner](../../packages/narrator/src/wasm.rs) → `rintawa/narrator/v1` → [Narrator UI](../../packages/narrator/src/main.tsx) | World setup establishes the roles and initial scene before a chat is ready |
| Location | `rintawa.world-atlas.location@1` on object | [Atlas owner](../../packages/world-atlas/src/wasm.rs) → [Atlas UI](../../packages/world-atlas/src/main.tsx) | Revision-guarded authoring; no generic Core Location type |
| Contextual scene | `rintawa.scenes.context@1`; member relation carries `rintawa.scenes.member@1` | [Scenes owner](../../packages/scenes/src/wasm.rs) → `rintawa/scenes/v2` → [Scenes UI](../../packages/scenes/src/main.tsx) | Existing same-World endpoints, duplicate/stale rejection; removal does not delete member |
| Conversation/message | Chat conversation object; entry relation to immutable message body, with speaker snapshot on the message | [Chat owner](../../packages/chat/src/wasm.rs) → paged recent/history/source APIs → [Chat UI](../../packages/chat/src/main.tsx) | Chat stores history and attribution; the workflow creates its Scenes context separately |
| Memory | Memory-owned subscriptions, observations/recollections and affect | [Memory owner](../../packages/memory/src/wasm.rs) → [workspace](../../packages/memory/src/main.tsx) | Source capture and opt-in; scene membership is not proof of observation |

All owner read/write paths ultimately use [WorldDataAccess](https://github.com/martrtr/rintawa/blob/main/crates/extension-engine/src/host_access.rs)
and the [World runtime](https://github.com/martrtr/rintawa/blob/main/crates/world-runtime/src/runtime.rs). Feature command
schemas/evaluators are registered by the owner package. The browser uses the
[bridge](../../web/bridge/src/index.ts) and
[domain client](../../web/domain/src/index.ts),
not direct SQL.

## Scene ownership

The [Scenes extension](../../packages/scenes/src/model.rs) owns generic contexts and
membership. World Atlas stores [locations](../../packages/world-atlas/src/model.rs)
and lore, and offers locations through a catalog for selection into scenes. Atlas
does not store its own scenes or contextual location bindings.

## Portraits

Static character portraits already work. Character profiles retain an asset reference;
Character UI obtains an image through `client.image`, displays it and revokes the
resource on cleanup. Inspect
[Character UI](../../packages/character/src/main.tsx)
and [Chat UI](../../packages/chat/src/main.tsx).

The current Core item model has no renderer-specific fields. Live2D and 3D avatars
are not implemented.

## World navigation

Home already searches Worlds; feature panels have their own lists/editors. There
is not yet one navigable/searchable tree “World → locations → characters → chats”.
Nor does the database currently promise that each character or conversation has one
physical location. A hierarchy based on physical location would therefore require additional domain
relationships.
