# Bounded, relevant Memory projection

## Observed defect and scope

Memory currently retains source evidence durably, but the output projection
ignores the narrative policy's existing history query and fills eight slots
with recent extractions followed by the **oldest** eligible literal observations
from the first 64 globally scanned records. The real synthetic 20-turn recall
fixture disclosed redundant shelf observations and duplicate key evidence;
after more extractions, a relevant middle recollection can fall outside both
the recent-eight cache and the first scan. Correct extraction alone is not
correct narrative recall.

## Behavior

- The stock Memory output binding opts in to the existing generic history
  projection (the same mechanism used for Atlas). No new public contract,
  foreign storage access, provider request, persistence schema or migration.
  Only the selected observer's enabled, narration-authorized subscription is
  read after the existing Chat source check.
- Rank active, eligible authored/extracted records and literal observations
  deterministically against the latest bounded public stimulus. Use case-folded
  Unicode lexical terms; favor material term overlap and semantic
  recollections, not arbitrary oldest records. Include a small recent semantic
  fallback when no terms match; no unrelated literal observations in a
  query-driven projection, with at most two literal fallback records. Literal text already present in the public window,
  or source evidence already represented by a selected recollection, must
  not occupy additional slots.
- Scan existing owner property **values** in bounded pages rather than
  loading every ID and its subscription repeatedly. Fully re-read and
  validate only selected records, including exact observer/conversation,
  active status, evidence checkpoint and unchanged selected body. The
  direct unqueried narration-context endpoint retains its 64-row scan bound.
  Query-driven projection scans up to 512 rows of each of the two record
  kinds, with a shared 512 KiB encoded-value scan budget; also consider the
  existing recent extraction IDs as the latest-tail fallback. Explicitly
  report a partial selection when a scan/result bound is reached. This is a
  bounded first improvement, not an infinite corpus search guarantee.
- Preserve the current eight-record/10 KiB result bound, subjective actor
  perspective, exact attributed evidence, authored state and cognition.
  No changing or deleting saved memory data. All output remains ordinary
  descriptive context; no authority or new write access.

## Acceptance

1. A middle extracted or authored fact older than the recent-eight cache
   and beyond the first 64 raw rows is selected ahead of unrelated literal
   observations when the current player asks about it.
2. Suppressed, foreign observer and out-of-checkpoint records never leak.
   Selected records keep source attribution; duplicate literal evidence
   and already-visible history are excluded.
3. The exact same bounded query has stable ordering and fingerprint;
   edited/suppressed selected records are not returned from stale page data.
4. Actual browser long-range recall requires the correct key-in-cup
   relation, not a keyword coincidence; test beyond the public history.
   Measure token count and pre-provider latency against the previous
   implementation. No extra inference call, no claims of unbounded recall.
