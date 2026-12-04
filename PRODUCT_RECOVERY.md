# Rintawa — Product Recovery and Production Quality Goal

## Primary objective

Transform the existing Rintawa application into a reliable, responsive, token-efficient, intuitive, production-quality AI roleplaying platform.

The primary measure of success is the actual end-user experience, not architectural sophistication, implementation of existing specifications, number of completed tasks, or passing unit tests alone.

The user must be able to configure a supported LLM provider, import a supported SillyTavern character card, start a roleplaying session, and enjoy extended gameplay without manually configuring characters, locations, world state, internal subsystems, or troubleshooting application failures.

## Authority

You are acting as the principal software engineer, product engineer, performance engineer, QA engineer, and technical lead responsible for the complete product outcome.

Existing specifications, architectural decisions, extension contracts, abstractions, and implementation details are subject to review.

Do not preserve an existing design merely because it was previously approved. If evidence demonstrates that it causes unnecessary complexity, latency, token consumption, instability, or poor usability, propose and implement a simpler solution.

Preserve essential security boundaries, data integrity, user data, and supported functionality. Make incompatible changes explicit. Do not add migration or compatibility code for retired internal preview models; do not delete or rewrite existing user data without authorization.

Prefer incremental, reversible improvements over speculative rewrites.

## Phase 1 — Establish product observability

Run the actual application and establish reproducible baselines.

Measure:

- End-to-end user interaction latency.
- Internal processing latency.
- Provider time to first token.
- Streaming responsiveness.
- Input, output and cached token consumption.
- LLM calls per user turn.
- Context composition by subsystem.
- Memory and CPU consumption.
- Database and extension execution overhead.
- Errors, retries, timeouts and stalled operations.

Distinguish external provider latency from Rintawa's internal overhead.

Create reproducible benchmarks and automated test fixtures.

Do not optimize based solely on source-code assumptions.

## Phase 2 — Establish the primary user journey

Implement automated browser-level verification of the following workflow:

1. Start a clean Rintawa instance.
2. Configure a supported LLM provider.
3. Import a supported SillyTavern character card.
4. Start a roleplaying session without mandatory manual world configuration.
5. Generate and receive a streamed response.
6. Continue an extended roleplaying session.
7. Cancel and regenerate responses.
8. Recover from provider failures and rate limits.
9. Reload the application and resume the session.
10. Verify persistent data and world-state consistency.

Treat failures in this workflow as critical product defects.

Provide a deterministic mock LLM provider for automated testing, including error injection, streaming, delays, malformed responses, rate limits and connection interruptions.

Use real provider calls only within an explicitly authorized testing budget.

## Phase 3 — Reliability and self-recovery

Systematically discover, reproduce and resolve defects.

For every discovered defect:

- Reproduce it.
- Identify its root cause.
- Fix the underlying issue.
- Add regression coverage.
- Verify the fix through the relevant user-facing workflow.

Eliminate unhandled exceptions, indefinite loading states, deadlocked operations, duplicate requests, inconsistent state transitions, silent failures and loss of user data.

Handle cancellation, timeouts, provider errors, rate limits, application restarts and interrupted streams gracefully.

Do not hide failures through empty catch blocks, unlimited retries, disabled assertions, skipped tests or misleading success states.

## Phase 4 — Token and latency optimization

Inspect the complete LLM execution pipeline.

Identify unnecessary calls, duplicated context, excessive orchestration, repeated processing, avoidable blocking operations and redundant extension interactions.

Optimize using measured evidence.

Prefer deterministic processing where LLM reasoning is unnecessary.

Use appropriate context budgeting, incremental processing, caching, relevance selection and asynchronous execution.

Move noncritical work out of the user-facing critical path.

Do not degrade narrative quality, character consistency, memory accuracy or world integrity merely to reduce token consumption.

Produce before-and-after measurements.

## Phase 5 — Product UX and frontend quality

Treat the interface as a professional consumer-facing application.

Use established interaction patterns from high-quality products such as Linear, Raycast, Figma and modern conversational applications where appropriate.

Prioritize simplicity, responsiveness, discoverability, consistency and progressive disclosure.

The user should not be required to understand internal architecture or configure internal systems.

Provide sensible defaults and automatic configuration where possible.

Translate technical errors into meaningful, actionable user feedback.

Preserve user input and conversation state after failures.

Use a consistent component system and visual language.

Validate every important interface in a real browser using screenshots and interactive testing.

Inspect normal, loading, empty, error, streaming and recovery states.

Do not consider an interface complete based on JSX, CSS or static code review alone.

## Phase 6 — Architecture simplification

Evaluate architectural complexity against measured product requirements.

Remove unnecessary abstraction layers, orchestration paths, redundant state representations and avoidable extension restrictions where justified.

Retain essential isolation, security and consistency guarantees.

Prefer the simplest architecture that satisfies the actual product requirements.

Do not introduce new frameworks, subsystems or abstraction layers without demonstrated necessity.

Keep architectural documentation concise and aligned with the implementation.

## Phase 7 — Final product validation

Validate the integrated product through:

- Automated end-to-end browser tests.
- Long-running roleplaying sessions of at least 200 turns using deterministic fixtures.
- Failure injection and recovery scenarios.
- SillyTavern import compatibility fixtures.
- Representative narrative-quality evaluations.
- Performance benchmarks.
- Token-consumption benchmarks.
- Visual and interaction review.
- Data persistence, isolation and absence of retired internal compatibility/migration paths.

Establish realistic numeric performance and token budgets from the baseline, and record them as regression thresholds.

The final product must demonstrate meaningful measurable improvements over the baseline without introducing critical regressions.

## Execution policy

Work autonomously and iteratively.

Maintain a prioritized defect and improvement backlog based on observed user impact.

Prioritize the primary user journey over unrelated feature development.

Do not stop after producing an audit, architecture proposal, specification or implementation plan.

Continue through implementation, testing, measurement and correction.

Do not require the user to manually reproduce ordinary defects that can be discovered through automated testing.

Maintain concise progress records, benchmark results and unresolved blockers across iterations.

Ask the user only when an essential decision, external credential, authorized spending budget or irreversible operation genuinely requires their involvement.

## Definition of Done

The goal is complete only when the primary roleplaying workflow is demonstrably reliable, responsive, intuitive and measurably more efficient.

Architectural compliance, passing unit tests, or implementation of a specification alone do not constitute completion.

Provide reproducible evidence for all completion claims.

Explicitly distinguish verified results from assumptions and remaining limitations.

Never mark this goal complete while known critical defects prevent normal gameplay.

If a genuine blocker makes completion impossible, report the blocker, supporting evidence, attempted solutions and the minimum action required from the user.
## Continuation requested during recovery

In addition to efficiency, the user requires a playable imported world with
self-discovery of temporary/recurring NPCs, locations and lasting memories,
without manual setup. The verified gaps and owner/lifecycle acceptance are
recorded in [Autonomous world continuity](docs/specs/autonomous-world-continuity.md).
Also prioritize responsive World creation/activation, connection recovery and
consistent error presentation: starting a World must not freeze other
available UI or require manual reconnect; measure cold and repeated startup
separately, maintain isolation and durable World state. The user's exact
Mushoku Tensei PNG is a private import regression fixture, not provider test
content. No migration of old experimental Worlds; preserve their data.

User continuation: make the discovery observer extensible through
[owner-contributed discovery definitions](docs/specs/discovery-contributors.md),
rather than coupling it to Character and Atlas. Record the separate
[generic AI-owned fictional state and automation concept](docs/specs/ai-world-state-and-automations.md)
for later implementation, including typed item-associated values,
bounded declarative automations and sandboxed future scripting/UI.

User clarified: the future State/automation extension must own and cleanly
remove its own data independently, use only references to foreign World
items, and have no access to modifying other owners' information. This is
an explicit acceptance boundary, not merely a UI preference.
