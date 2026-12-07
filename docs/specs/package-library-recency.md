# Local package library recency

The local artifact catalog currently pages by digest, which is not a build
order. Distinct immutable archives can share a package ID and version, and
a renamed package or new logo may exist only in an archive past the first page.

Core remains the owner of the local CAS. Its existing bounded, Host-only
`artifact-store.list-rtw` inventory returns most recently stored archives first,
using their filesystem modification time (the time new immutable bytes were
published locally), then a deterministic exact key for ties. This is local
import recency, not a claim about upstream publication time or semantic-version
precedence. Reimporting an identical digest does not make a new build. Malformed
or undated entries are retained and have deterministic placement. The opaque
paging key carries the order; callers pass it back unchanged. Pagination is not
a snapshot. No new persistent catalog, timestamp in RTW, grants, or WIT fields.

Packages groups library rows by stable package ID, choosing the first (latest)
archive for the row name, icon, version and default details. Later pages append
historical alternatives without changing the representative. Explicit version
selection always displays and acts on the exact archive. Installed rows retain
the exact selected activation and its metadata, not an implicit upgrade.
The local launcher already updates exact stock selections; no auto-selection,
deletion, migration, or rewriting of historical archive bytes is added.

Acceptance: same-ID, same-version builds imported in known order, different
names and icons, including older builds beyond the first page. The latest
appears immediately; paging does not replace it. Reimporting identical bytes
does not change recency. Historical exact selection remains available, and
its own name/icon/digest appear in details. Bad archive rows remain inert and
permissions/limits are unchanged.
