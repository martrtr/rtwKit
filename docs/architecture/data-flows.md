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
| Character | Object with Character card property and asset references | [owner list/get](../../packages/character/src/wasm.rs) → `rintawa/character/v1` → [Character UI](../../packages/character/src/main.tsx) | Owner validates import/authoring, captures revisions and commits properties |
| Player persona | Character-owned persona object; separate from imported NPC card | [persona model](../../packages/character/src/model.rs) → owner service → [PersonaEditor](../../packages/character/src/PersonaEditor.tsx) | Persona choice/capture must not rewrite historical message identity |
| Location | `rintawa.world-atlas.location@1` on object | [Atlas owner](../../packages/world-atlas/src/wasm.rs) → [Atlas UI](../../packages/world-atlas/src/main.tsx) | Revision-guarded authoring; no generic Core Location type |
| Contextual scene | `rintawa.scenes.context@1`; member relation carries `rintawa.scenes.member@1` | [Scenes owner](../../packages/scenes/src/wasm.rs) → `rintawa/scenes/v2` → [Scenes UI](../../packages/scenes/src/main.tsx) | Existing same-World endpoints, duplicate/stale rejection; removal does not delete member |
| Conversation/message | Chat conversation object; entry relation to immutable message body | [Chat owner](../../packages/chat/src/wasm.rs) → paged recent/history/context APIs → [Chat UI](../../packages/chat/src/main.tsx) | Exact entry membership, body revision and publication preconditions; body alone does not identify a fork occurrence |
| Memory | Memory-owned subscriptions, observations/recollections and affect | [Memory owner](../../packages/memory/src/wasm.rs) → [workspace](../../packages/memory/src/main.tsx) | Source capture and opt-in; scene membership is not proof of observation |

All owner read/write paths ultimately use [WorldDataAccess](https://github.com/martrtr/rintawa/blob/main/crates/extension-engine/src/host_access.rs)
and the [World runtime](https://github.com/martrtr/rintawa/blob/main/crates/world-runtime/src/runtime.rs). Feature command
schemas/evaluators are registered by the owner package. The browser uses the
[bridge](../../web/bridge/src/index.ts) and
[domain client](../../web/domain/src/index.ts),
not direct SQL.

## Two scene models

Atlas also contains `rintawa.world-atlas.scene@1` and an `at` relation to a location:
[model](../../packages/world-atlas/src/model.rs).
Its UI creates/edits/moves these objects. The Scenes package's contextual membership
is a different schema and service. They are not synchronized aliases of one object.
Both currently appear as “Scenes” in their respective panels.

The two schemas have independent owners and live consumers. Their names overlap,
but they represent different relationships.

## Portraits

Static character portraits already work. The importer retains an asset reference;
Character UI obtains an image through `client.image`, displays it and revokes the
resource on cleanup. Chat also loads the selected character portrait. Inspect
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
