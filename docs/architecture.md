# Standard extensions

rtwKit supplies Rintawa's application packages: domain owners, execution policies
and browser interfaces. Core provides isolated execution, transport and persistence.
Each package is built and distributed as an immutable RTW.

```mermaid
flowchart TB
    subgraph Browser[Browser]
        Shell[Web shell] --> Panels[Isolated feature panels]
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
    class Shell,Panels,Bridge ui
    class Runner,Policy,AI execution
    class DB data
    click Runner "../packages/narrator/src/runner.rs"
    click Policy "../crates/narrative-policy/src/lib.rs"
    click Bridge "../web/bridge/src/index.ts"
```

## Packages

| Package | Responsibility | Code |
| --- | --- | --- |
| web-runtime | Hosted web target, HTTP/session and bridge | [runtime](../packages/web-runtime) |
| web-ui | Shell, isolated panels and layout | [shell](../packages/web-ui/src) |
| settings-ui / package-manager | Settings contributions and package configuration | [settings](../packages/settings-ui), [packages](../packages/package-manager) |
| narrator | Bounded execution runner | [runner](../packages/narrator), [protocol](../crates/execution-contracts/src/protocol.rs) |
| narrative-policy / narrative-direction | Narrative composition and speaker selection | [policy](../crates/narrative-policy), [direction](../crates/narrative-direction) |
| ai-provider | Connections, inference and per-instance defaults | [provider](../packages/ai-provider/README.md) |
| character / chat | Cards, portraits, personas, conversations and history | [character](../packages/character), [chat](../packages/chat) |
| scenes / world-atlas | Context membership, locations and lore | [scenes](../packages/scenes), [atlas](../packages/world-atlas) |
| memory | Source-bound observations and Psychology | [memory](../packages/memory) |
| dice | Contributed Chat action and panel | [dice](../packages/dice) |

## Composition

The historical package name `narrator` identifies the generic runner. It has no
Character, Scene or Chat model. A policy requests operations through profile binding
keys; the runner captures targets, enforces budgets and observes results. The owner
validates each operation and persists domain changes.

[Weather](../examples/execution-weather) adds narrative facts through configuration.
[Counter](../examples/execution-counter) uses the same runner without narrative packages.
The wire types live in [execution-contracts](../crates/execution-contracts/src/lib.rs);
browser clients use [bridge](../web/bridge/src/index.ts) and
[domain](../web/domain/src/index.ts).

Panels contribute isolated views and actions. Data belongs to feature owners;
selection and drafts belong to the view. [Data flows](architecture/data-flows.md)
trace the current owners, schemas and editors, including the distinction between
Atlas scenes and contextual Scenes.

[Core architecture](https://github.com/martrtr/rintawa/blob/main/docs/architecture.md)
covers lifecycle, transport and storage; its
[API guide](https://github.com/martrtr/rintawa/blob/main/docs/engineering/public-api-guide.md)
covers identity and capability boundaries. Core and RTWs target the same ABI.
