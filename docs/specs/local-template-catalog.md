# Local stock roleplay template catalog

The trusted local launcher imports the current, verified Text Roleplay RTW
before refreshing its local catalog. A complete stock World template embeds
all stock World extensions (including Packages), keeps the shell
and runtime as Host responsibilities, requests each World component's declared
runtime grants, and selects only the existing domain/settings providers.

Core's immutable extension artifact store and existing Worlds are not changed
by catalog housekeeping. While holding the local launch and refresh locks,
the launcher retains the current template digest in artifacts/sha256 and
archives superseded stock Text Roleplay templates by their full digest filename
in artifacts/local-template-history. Stock recognition requires a known exact
name, description, entry, and stock slot/package composition; custom templates
with other metadata, assets or composition remain in the catalog. Templates
without a distinct identity from the stock metadata are treated as stock.
Only verified template RTW bytes are moved, never extension artifacts; no
historical template is instantiated, migrated or modified. An existing history
file must match the expected digest before the catalog copy can be removed.
Unrecognized or invalid files are left alone; an unavailable current verified
template or conflicting history file stops the refresh.

Acceptance: a complete local template includes current stock World extensions and Packages grants and
artifacts without domain provider pins. A synthetic catalog containing current,
superseded stock, unrelated, custom same-name and extension RTWs retains all
but the superseded stock entries verbatim; a repeated refresh is a no-op.

The local launcher builds an optimized release Host, not a debug Host. The
verified RTW installation populates the existing private Wasmtime compilation
cache on Linux before the application opens; the portable template contains
WASM bytes only, never executable native cache artifacts. Cache eviction or
configuration failure does not alter installation or World semantics. Direct
CLI installation and exact package selection use the same preparation path.
World composition preflight reuses the immutable compiler/code cache, not
guest instances or permissions. Raw CAS insertion alone is not installation.
