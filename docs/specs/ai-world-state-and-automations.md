# Universal AI-owned fictional state and automations — future scope

User idea 2026-12-04: allow AI to record useful structured facts that do not
yet have dedicated extension owners, e.g. items carried by a fictional NPC,
HP, time, weather, resources; associate them with relevant native items.
Later AI can create small automations and custom mini interfaces, so simple
RPG-like mechanics work without a dedicated D&D/inventory extension.

## Proposed ownership and extension points

- A replaceable generic State extension owns typed, namespaced records
  with stable IDs, optional native item / Scene references, revision,
  author/provenance, value schema and update rules. No foreign DB writes.
  Explicit owner operations read, propose/validate, commit and undo
  reversible changes. Do not duplicate records already owned by dedicated
  Character, Atlas, inventory or rules extensions. A dedicated extension
  can contribute its own state/context and actions through existing
  contracts without replacing the generic State owner.
- State context contributor selects only relevant records for the current
  Scene and speaker. State attached to a participant follows the native
  item into the active Scene; no parallel cast. Private vs public visibility
  is explicit; authored values are authoritative, inferred observations
  carry provenance and uncertainty. Bound total/context bytes and updates.
- AI state changes should consume committed public events or explicitly
  requested tool/actions, not leaked private reasoning or raw streaming
  fragments. Batch, dedup, guard revisions; no implicit repeated paid
  request for an unknown outcome. User can inspect actual changes and
  disable automatic updates.
- Automations first use declarative triggers/conditions/typed actions
  (e.g. advance fictional clock on committed event, clamp HP, update
  weather using deterministic rules). An explicit contract provides
  available bounded actions. Future model-generated scripts run only
  inside a capability-restricted sandbox over fictional state; no arbitrary
  native code, filesystem, shell, network, credentials or real-world
  system actions. Enforce execution/resource limits, deterministic inputs,
  audit/review, disable and rollback. No autonomous offensive workflows.
  A script cannot grant itself access or bypass owner validation.
- Future generated mini interfaces render validated declarative components
  (lists, counters, gauges, forms) and permitted State actions, not
  arbitrary trusted browser code or arbitrary host capabilities.

## Acceptance before implementation is declared complete

Fresh story creates fictional inventory/HP/time records with evidence,
relevant state appears for participants without manual setup, updates are
bounded, explicit and durable, other extensions coexist without replacing
the State owner, provider cost is measured, and user can see/edit/disable/
undo state and automations. Test malformed model outputs, ambiguous writes,
owner replacement, fork/reload, authored edits, and sandbox limits.
This is backlog, not a claim that arbitrary scripting or auto inventory
already works.

## Mandatory isolation and removability (user clarification)

The generic AI state/automation package is an **independent owner**. Its
records, schemas, scripts, UI definitions, rule state and revisions live in
its own namespace and are independently enumerable/exportable/removable.
Associations to Character, Scene or any other native object are references,
never ownership or edits of those objects. The owner must be able to delete
one automation and optionally all records it created, or remove the entire
feature's own data after explicit user confirmation, without deleting or
rewriting foreign records, messages, scenes or history. Removing an owner
must not leave a hidden ongoing task, stale authority or execution handle.

The model and its scripts are granted **no foreign write capability**.
They can read only the explicitly permitted public context through owner
contracts and propose/mutate the generic owner's own records under its
validation rules. Attaching its own data to a foreign item must not require
a foreign write: refer to the item's stable ID from owner data and expose
it via a context contribution. Dedicated inventory/HP/weather extensions
retain their own authority; the generic owner must not overwrite them or
use scripted calls to bypass their validation. Any future integration
requiring foreign writes is a separate explicitly reviewed contract, not
a default permission or auto-granted script capability.
