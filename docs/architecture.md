# Standard extensions

rtwKit supplies Rintawa's application packages: domain owners, execution policies
and browser interfaces. Core provides isolated execution, transport and persistence.
Each package is built and distributed as an immutable RTW.

```mermaid
flowchart TB
    subgraph Browser[Browser]
        Shell[Trusted web shell] --> Home[Baseline Home]
        Shell -->|World entry or selected renderer| World[World surface]
        World --> Panels[Isolated feature panels]
    end
    Panels <-->|requests / replies| Bridge[Web runtime and bridge]
    Bridge <-->|scoped transport| Owners[Character · Chat · Scenes · Atlas · Memory]
    Bridge --> Runner[Execution runner]
    Runner <-->|plan / outcomes| Policy[Narrative policy]
    Runner -->|bound operations| Owners
    Runner -->|generate| AI[AI provider]
    Owners -->|commands and reads| Core[Core World runtime]
    Core --> DB[(World SQLite)]
    AI -->|approved HTTP| Models[Model services]
    classDef ui fill:#f3e8ff,stroke:#9333ea,color:#3b0764
    classDef execution fill:#dbeafe,stroke:#2563eb,color:#172554
    classDef data fill:#dcfce7,stroke:#16a34a,color:#14532d
    class Shell,Home,World,Panels,Bridge ui
    class Runner,Policy,AI execution
    class DB data
    click Runner "../packages/execution/src/runner.rs"
    click Policy "../crates/narrative-policy/src/lib.rs"
    click Bridge "../web/bridge/src/index.ts"
```

## Packages

| Package | Responsibility | Code |
| --- | --- | --- |
| web-runtime | Hosted web target, HTTP/session and bridge | [runtime](../packages/web-runtime) |
| web-ui | Home, session host, emergency return and trusted dialogs | [shell](../packages/web-ui/src) |
| world-ui | Text Roleplay's World renderer, navigation and panel layout | [workspace](../packages/world-ui/src) |
| settings-ui / package-manager | Settings contributions and package configuration | [settings](../packages/settings-ui), [packages](../packages/package-manager) |
| events / initiative | Optional external observations, independent watches and bounded autonomous dialogue | [adapter contract](../packages/events/README.md), [scheduler](../packages/initiative/src/lib.rs) |
| execution | Bounded execution runner | [runner](../packages/execution), [protocol](../crates/execution-contracts/src/protocol.rs) |
| translator | Ordered translation via shared cloud and local connections or the selected inference provider | [translator](../packages/translator) |
| narrator | Native Narrator and World setup | [narrator](../packages/narrator) |
| tavern | One-time story-source adapter, external JSON/PNG decoding | [source](../packages/tavern) |
| narrative-policy / narrative-direction | Narrative composition and speaker selection | [policy](../crates/narrative-policy), [direction](../crates/narrative-direction) |
| ai-provider | Connections, inference and per-instance defaults | [provider](../packages/ai-provider/README.md) |
| character / chat | Native actor profiles, portraits, conversations and history | [character](../packages/character), [chat](../packages/chat) |
| scenes / world-atlas | Context membership, locations and lore | [scenes](../packages/scenes), [atlas](../packages/world-atlas) |
| memory | Source-bound observations and Psychology | [memory](../packages/memory) |

## Composition

The execution package provides the generic runner. It has no
Character, Scene or Chat model. A policy requests operations through profile binding
keys; the runner captures targets, enforces budgets and observes results. The owner
validates each operation and persists domain changes.

[Weather](../examples/execution-weather) adds narrative facts through configuration.
[Actor state](../examples/execution-actor-state) demonstrates an independent
selected-character condition alongside Memory: its own state/schema, pure reaction
to captured public history, and private Output context. Neither example requires
editing a stock extension. Durable mechanics can consume the attributed Chat
source with their own revisioned checkpoint; read contributions must remain pure.
[Counter](../examples/execution-counter) uses the same runner without narrative packages.
The wire types live in [execution-contracts](../crates/execution-contracts/src/lib.rs);
browser clients use [bridge](../web/bridge/src/index.ts) and
[domain](../web/domain/src/index.ts).

Panels contribute isolated views and actions. Data belongs to feature owners;
transient selection and edits belong to the view. Narrator owns the durable initial World draft. [Data flows](architecture/data-flows.md)
trace the current owners, schemas and editors, including scene membership and Atlas locations.

[Core architecture](https://github.com/martrtr/rintawa/blob/main/docs/architecture.md)
covers lifecycle, transport and storage; its
[API guide](https://github.com/martrtr/rintawa/blob/main/docs/engineering/public-api-guide.md)
covers identity and capability boundaries. Core and RTWs target the same ABI.
