//! Bounded owner-local ranking. Only fully revalidated selected records leave
//! Memory's internal candidate scan.
use crate::{
    extraction,
    model::{self, Graph, Result, Subscription},
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

const QUERY_ROWS_PER_KIND: usize = 512;
const DIRECT_ROWS: usize = 64;
const SCAN_BYTES: usize = 512 * 1024;
const MAX_RECORDS: usize = 8;
const MAX_VALIDATED: usize = 32;
const MAX_LITERAL: usize = 2;

#[derive(Default)]
pub(crate) struct RecallQuery {
    projected: bool,
    terms: BTreeSet<String>,
    visible: BTreeSet<String>,
}

fn terms<'a>(words: impl Iterator<Item = &'a str>, limit: usize) -> BTreeSet<String> {
    words
        .filter_map(|word| {
            if !(3..=64).contains(&word.chars().count()) {
                return None;
            }
            let word = word.to_lowercase();
            // Only common connecting words; names and concrete terms remain
            // independent of the language used for the story.
            if matches!(
                word.as_str(),
                "the"
                    | "and"
                    | "for"
                    | "with"
                    | "you"
                    | "your"
                    | "was"
                    | "were"
                    | "are"
                    | "this"
                    | "that"
                    | "what"
                    | "where"
                    | "when"
                    | "how"
                    | "did"
                    | "does"
                    | "have"
                    | "has"
                    | "had"
                    | "from"
                    | "not"
                    | "это"
                    | "как"
                    | "что"
                    | "где"
                    | "когда"
                    | "или"
                    | "для"
                    | "его"
                    | "она"
                    | "они"
                    | "мне"
                    | "меня"
                    | "тебя"
                    | "твой"
                    | "мой"
                    | "был"
                    | "была"
                    | "были"
                    | "есть"
                    | "так"
                    | "там"
                    | "тут"
            ) {
                return None;
            }
            Some(word)
        })
        .take(limit)
        .collect()
}

impl RecallQuery {
    pub(crate) fn from_projection(value: &Value) -> Result<Self> {
        if value.is_null() {
            return Ok(Self::default());
        }
        let rows = value.as_array().ok_or("invalid-context-query")?;
        if rows.len() > 128 {
            return Err("invalid-context-query");
        }
        let mut visible = BTreeSet::new();
        let mut latest = None;
        for row in rows {
            let text = row["text"].as_str().ok_or("invalid-context-query")?;
            if text.len() > 16 * 1024 {
                return Err("invalid-context-query");
            }
            if matches!(row["role"].as_str(), Some("user" | "assistant")) {
                visible.insert(text.to_owned());
                latest = Some(text);
            }
        }
        // The latest actual stimulus must dominate. A long previous assistant
        // paragraph must not drown a short direct player question in terms.
        let terms = latest
            .map(|text| terms(text.rsplit(|c: char| !c.is_alphanumeric()), 64))
            .unwrap_or_default();
        Ok(Self {
            projected: true,
            terms,
            visible,
        })
    }

    // Extraction appends exact source quotations to durable records. A quote
    // already in the public prompt can be omitted from the transient recall.
    fn without_visible_quotes(&self, body: &str) -> String {
        let mut result = body.to_owned();
        for text in &self.visible {
            if text.len() > result.len() {
                continue;
            }
            for prefix in ["\nQuoted player message: ", "\nQuoted actor message: "] {
                let quote = format!("{prefix}{text}");
                if let Some(start) = result.find(&quote) {
                    let end = start + quote.len();
                    if end == result.len() || result[end..].starts_with("\nQuoted ") {
                        result.replace_range(start..end, "");
                    }
                }
            }
        }
        result
    }

    pub(crate) fn score(&self, body: &str) -> usize {
        if self.terms.is_empty() {
            return 0;
        }
        let body_terms = terms(body.split(|c: char| !c.is_alphanumeric()), 512);
        self.terms
            .iter()
            .filter(|term| {
                body_terms.contains(*term)
                    || (term.chars().count() >= 4
                        && body_terms.iter().any(|word| {
                            word.chars().count() >= 4
                                && word.chars().take(4).eq(term.chars().take(4))
                        }))
            })
            .count()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Literal,
    Extracted,
    Authored,
}

struct Candidate {
    id: Uuid,
    kind: Kind,
    score: usize,
    body: String,
}
impl Candidate {
    fn new(id: Uuid, kind: Kind, body: String, query: &RecallQuery) -> Option<Self> {
        let score = query.score(&body);
        if query.projected
            && ((kind == Kind::Literal && score == 0)
                || (kind != Kind::Authored && query.visible.contains(&body)))
        {
            return None;
        }
        Some(Self {
            id,
            kind,
            score,
            body,
        })
    }
    fn rank(&self) -> (usize, Kind, Uuid) {
        (self.score, self.kind, self.id)
    }
}

fn eligible_recollection(r: &extraction::Recollection, id: Uuid, sub: &Subscription) -> bool {
    r.subscription_id == id
        && r.observer_id == sub.observer_id
        && r.status == model::Status::Active
        && sub
            .last_entry_id
            .is_some_and(|last| r.provenance.evidence.iter().all(|e| e.entry_id <= last))
}

fn evidence_ids(row: &Value) -> BTreeSet<Uuid> {
    row["provenance"]["evidence"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(row.get("evidence").filter(|v| v.is_object()))
        .filter_map(|e| {
            e["entryId"]
                .as_str()
                .and_then(|id| Uuid::parse_str(id).ok())
        })
        .collect()
}

pub(crate) fn select(
    g: &impl Graph,
    id: Uuid,
    sub: &Subscription,
    query: &RecallQuery,
    fits: impl Fn(&[Value], bool, usize) -> Result<bool>,
) -> Result<(Vec<Value>, bool, usize)> {
    let mut sources = BTreeMap::from([(id, Some(sub.clone()))]);
    let mut source = |sid: Uuid| -> Result<Option<Subscription>> {
        if let std::collections::btree_map::Entry::Vacant(entry) = sources.entry(sid) {
            let value = match model::subscription(g, sid) {
                Ok(s) if s.observer_id == sub.observer_id => Some(s),
                Ok(_) | Err("not-found") => None,
                Err(e) => return Err(e),
            };
            entry.insert(value);
        }
        Ok(sources[&sid].clone())
    };
    let extraction = extraction::state(g, id)?;
    let mut candidates = BTreeMap::new();
    let mut bytes = 0usize;
    let mut total = 0usize;
    let mut truncated = false;
    let mut omitted = 0usize;
    // Scan semantic recollections first, then literal/authored observations.
    // Never disclose a scanned DTO: selected rows are read through full owner
    // validation below. The page is just a bounded ranking input.
    for key in [extraction::RECORD, model::RECORD] {
        let mut after = None;
        let mut scanned = 0usize;
        let limit = if query.projected {
            QUERY_ROWS_PER_KIND
        } else {
            DIRECT_ROWS.saturating_sub(total)
        };
        if limit == 0 {
            truncated = true;
            break;
        }
        loop {
            if scanned == limit || bytes >= SCAN_BYTES {
                truncated = true;
                break;
            }
            let (page, complete) = g.page_values(key, after, (limit - scanned).min(32) as u32)?;
            if page.is_empty() && !complete {
                return Err("invalid-stored-data");
            }
            let mut exhausted = true;
            for (rid, value) in page {
                if after.is_some_and(|a| rid <= a) {
                    return Err("invalid-stored-data");
                }
                after = Some(rid);
                scanned += 1;
                total += 1;
                let size = serde_json::to_vec(&value)
                    .map_err(|_| "invalid-stored-data")?
                    .len();
                if bytes.saturating_add(size) > SCAN_BYTES {
                    bytes = SCAN_BYTES;
                    truncated = true;
                    exhausted = false;
                    break;
                }
                bytes += size;
                let candidate = if key == extraction::RECORD {
                    let r: extraction::Recollection =
                        serde_json::from_value(value).map_err(|_| "invalid-stored-data")?;
                    if r.observer_id != sub.observer_id {
                        continue;
                    }
                    if !source(r.subscription_id)?
                        .is_some_and(|s| eligible_recollection(&r, r.subscription_id, &s))
                    {
                        continue;
                    }
                    if !extraction::record_valid(&r) {
                        return Err("invalid-stored-data");
                    }
                    Candidate::new(rid, Kind::Extracted, r.body, query)
                } else {
                    let r: model::Record =
                        serde_json::from_value(value).map_err(|_| "invalid-stored-data")?;
                    if r.observer_id != sub.observer_id {
                        continue;
                    }
                    if !match r.subscription_id {
                        None => r.eligible_for_narration(id, sub),
                        Some(sid) => {
                            source(sid)?.is_some_and(|s| r.eligible_for_narration(sid, &s))
                        }
                    } {
                        continue;
                    }
                    if !r.valid() {
                        return Err("invalid-stored-data");
                    }
                    let kind = if r.kind == model::Kind::Authored {
                        Kind::Authored
                    } else {
                        // A raw source record is not proof that the observer
                        // heard it. When using subjective extraction, only the
                        // observer's own lines can bypass it via keyword recall.
                        if query.projected
                            && extraction.settings.enabled
                            && !r
                                .evidence
                                .as_ref()
                                .and_then(|e| e.attribution.as_ref())
                                .is_some_and(|a| a.subject == sub.observer_id)
                        {
                            continue;
                        }
                        Kind::Literal
                    };
                    Candidate::new(rid, kind, r.body, query)
                };
                if let Some(candidate) = candidate {
                    candidates.insert(rid, candidate);
                }
            }
            if complete && exhausted {
                break;
            }
            if !exhausted {
                break;
            }
        }
    }

    // These exact owner-maintained IDs cover the latest semantic tail even
    // if the bounded page scan could not reach it.
    for rid in extraction.recent_ids {
        if candidates.contains_key(&rid) {
            continue;
        }
        let r = extraction::record(g, rid)?;
        if r.subscription_id != id {
            return Err("invalid-stored-data");
        }
        if eligible_recollection(&r, id, sub)
            && let Some(c) = Candidate::new(rid, Kind::Extracted, r.body, query)
        {
            candidates.insert(rid, c);
        }
    }

    let mut candidates = candidates.into_values().collect::<Vec<_>>();
    candidates.sort_by_key(|c| std::cmp::Reverse(c.rank()));
    let mut records: Vec<Value> = Vec::new();
    let mut fallback = 0usize;
    let mut validated = 0usize;
    let count = candidates.len();
    for (index, c) in candidates.into_iter().enumerate() {
        if query.projected && c.score == 0 && fallback >= 2 {
            continue;
        }
        if query.projected
            && c.kind == Kind::Literal
            && records
                .iter()
                .filter(|r| r["kind"] == "transcript-observation")
                .count()
                >= MAX_LITERAL
        {
            truncated = true;
            omitted += 1;
            continue;
        }
        if records.len() >= MAX_RECORDS || validated == MAX_VALIDATED {
            truncated = true;
            omitted += count - index;
            break;
        }
        validated += 1;
        let mut row = if c.kind == Kind::Extracted {
            let r = extraction::record(g, c.id)?;
            if !source(r.subscription_id)?
                .is_some_and(|s| eligible_recollection(&r, r.subscription_id, &s))
                || r.body != c.body
            {
                truncated = true;
                omitted += 1;
                continue;
            }
            extraction::dto(c.id, r, false)
        } else {
            let r = model::record(g, c.id)?;
            if !match r.subscription_id {
                None => r.eligible_for_narration(id, sub),
                Some(sid) => source(sid)?.is_some_and(|s| r.eligible_for_narration(sid, &s)),
            } || r.body != c.body
                || (r.kind == model::Kind::Authored) != (c.kind == Kind::Authored)
            {
                truncated = true;
                omitted += 1;
                continue;
            }
            model::dto(c.id, r, false)
        };
        if c.kind == Kind::Extracted && row["authorEdited"] != true {
            let body = row["body"].as_str().ok_or("invalid-stored-data")?;
            row["body"] = Value::String(query.without_visible_quotes(body));
        }
        if records.iter().any(|r| r["body"] == row["body"]) {
            continue;
        }
        let evidence = evidence_ids(&row);
        if c.kind == Kind::Literal
            && records
                .iter()
                .any(|r| r["kind"] == "extracted" && !evidence.is_disjoint(&evidence_ids(r)))
        {
            continue;
        }
        let mut proposed = records.clone();
        if c.kind == Kind::Extracted {
            proposed.retain(|r| {
                r["kind"] != "transcript-observation" || evidence.is_disjoint(&evidence_ids(r))
            });
        }
        proposed.push(row);
        if proposed.len() > MAX_RECORDS || !fits(&proposed, true, omitted)? {
            truncated = true;
            omitted += 1;
            continue;
        }
        records = proposed;
        if c.score == 0 {
            fallback += 1;
        }
    }
    Ok((records, truncated, omitted))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn recall_omits_only_complete_quoted_messages_already_in_prompt() {
        let query = RecallQuery::from_projection(&json!([
            {"role":"user","text":"The key is here."},
            {"role":"assistant","text":"I heard you."}
        ]))
        .unwrap();
        let body = "I remember the key.\nQuoted player message: The key is here.\nQuoted actor message: I heard you.\nQuoted actor message: Older fact.";
        assert_eq!(
            query.without_visible_quotes(body),
            "I remember the key.\nQuoted actor message: Older fact."
        );
        let partial = "I remember.\nQuoted player message: The key is here. But not now.";
        assert_eq!(query.without_visible_quotes(partial), partial);
        assert_eq!(RecallQuery::default().without_visible_quotes(body), body);
    }
}
