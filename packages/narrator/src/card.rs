use super::*;
use crate::analysis::{self, Catalog};
use rintawa_discovery_contracts as discovery;
use rintawa_inference_contracts::{execution::GenerationClass, guest_operation::Inference};
use std::collections::VecDeque;

#[derive(Default)]
pub(super) struct Owners {
    peers: Option<Vec<(Caller, bool)>>,
    definitions: Catalog,
    rpc: Rpc,
}
impl Owners {
    fn load(&mut self) -> R<bool> {
        if self.peers.is_none() {
            let peers = runtime_context::selected_providers(discovery::CONTRACT, 1)
                .map_err(|_| "missing-contributor")?;
            if peers.len() > discovery::MAX_CONTRIBUTORS {
                return Err("too-many-contributors");
            }
            let extras = match runtime_context::selected_providers(discovery::ENRICHER, 1) {
                Ok(peers) => peers,
                // Core reports an uninstalled optional contract as rejected.
                // Saved enrichments still require their exact provider in Entity::check.
                Err(runtime_context::Error::Rejected) => vec![],
                Err(_) => return Err("missing-contributor"),
            };
            if extras.len() > discovery::MAX_CONTRIBUTORS {
                return Err("too-many-contributors");
            }
            self.peers = Some(
                extras
                    .iter()
                    .map(|p| (caller(p), true))
                    .chain(peers.iter().map(|p| (caller(p), false)))
                    .collect(),
            );
        }
        let peers = self.peers.as_mut().unwrap();
        let Some((peer, extra)) = peers.last() else {
            if self.definitions.owners.is_empty() {
                return Err("missing-contributor");
            }
            return Ok(true);
        };
        self.rpc.target = Some(peer.clone());
        let (contract, point) = if *extra {
            (discovery::ENRICHER, discovery::ENRICH_POINT)
        } else {
            (discovery::CONTRACT, discovery::POINT)
        };
        if let Some(value) = self
            .rpc
            .advance(contract, 1, point, json!({"method":"describe"}))?
        {
            let instance = peer.instance_id.clone();
            let component = peer.component_id.clone();
            let duplicate = if *extra {
                let d: discovery::Enricher = decode(&value)?;
                d.valid()
                    && self.definitions.owners.contains_key(&d.target)
                    && self
                        .definitions
                        .enrichers
                        .insert(d.id.clone(), (instance, component, d))
                        .is_some()
            } else {
                let d: discovery::Descriptor = decode(&value)?;
                d.valid()
                    && d.setup.is_some()
                    && self
                        .definitions
                        .owners
                        .insert(d.kind.clone(), (instance, component, d))
                        .is_some()
            };
            if duplicate {
                return Err("ambiguous-contributor");
            }
            peers.pop();
        }
        Ok(false)
    }
    pub(super) fn check(&mut self, d: &Draft) -> R<bool> {
        if d.selected_entities().next().is_none() {
            return Ok(true);
        }
        if !self.load()? {
            return Ok(false);
        }
        for e in d.selected_entities() {
            e.check(&self.definitions)?
        }
        Ok(true)
    }
}

pub(super) struct Analyze {
    draft: Option<Asset>,
    reader: Document,
    owners: Owners,
    queue: VecDeque<Asset>,
    source: String,
    comment: String,
    partial: bool,
    inference: Option<Inference>,
}
impl Analyze {
    pub(super) fn new(asset: Asset, comment: String) -> Self {
        Self {
            draft: Some(asset),
            comment,
            reader: Document::default(),
            owners: Owners::default(),
            queue: VecDeque::new(),
            source: String::new(),
            partial: false,
            inference: None,
        }
    }
    pub(super) fn progress(&self) -> Value {
        match &self.inference {
            None => json!({"stage":"reading"}),
            Some(model) => json!({"stage":"model","bytes":model.received_bytes()}),
        }
    }

    pub(super) fn advance(&mut self) -> R<Option<Value>> {
        if let Some(asset) = &self.draft {
            let Some(bytes) = self
                .reader
                .read(asset, "application/json", 4 * 1024 * 1024)?
            else {
                return Ok(None);
            };
            let d: Draft = serde_json::from_slice(&bytes).map_err(|_| "invalid-draft")?;
            if d.story.source.is_null() {
                return Err("invalid-source");
            }
            let story = d.story;
            let n = story.narrator;
            self.source = n.name;
            let opening = story
                .openings
                .into_iter()
                .find(|o| Some(&o.id) == d.opening_id.as_ref())
                .and_then(|o| o.text);
            let mut seen = std::collections::BTreeSet::new();
            for a in [opening, n.description, n.personality, story.scenario]
                .into_iter()
                .flatten()
                .chain(
                    story
                        .lore
                        .iter()
                        .filter(|l| l["enabled"] == true)
                        .filter_map(|l| decode::<Asset>(&l["content"]).ok()),
                )
            {
                if seen.insert(a.digest.clone()) {
                    self.queue.push_back(a)
                }
            }
            self.draft = None;
            return Ok(None);
        }
        if !self.owners.load()? {
            return Ok(None);
        }
        if let Some(a) = self.queue.front() {
            let Some(bytes) = self.reader.read(a, "text/plain", 4 * 1024 * 1024)? else {
                return Ok(None);
            };
            let text = std::str::from_utf8(&bytes)
                .map_err(|_| "invalid-document")?
                .trim();
            self.source.push('\n');
            let remaining = 24000usize.saturating_sub(self.source.len());
            self.source
                .push_str(&text[..text.floor_char_boundary(remaining.min(text.len()))]);
            self.queue.pop_front();
            if text.len() > remaining {
                self.partial = true;
                self.queue.clear();
            }
            return Ok(None);
        }
        if self.inference.is_none() {
            self.inference = Some(Inference::with_limit(
                analysis::messages(&self.source, &self.owners.definitions, &self.comment),
                24000,
                Some(1800),
                None,
                GenerationClass::Interactive,
            )?);
            return Ok(None);
        }
        let Some(result) = self.inference.as_mut().unwrap().poll(false) else {
            return Ok(None);
        };
        let review = analysis::interpret(
            &result.map_err(|_| "analysis-failed")?,
            &self.source,
            &self.owners.definitions,
            self.partial,
        )?;
        Ok(Some(json!({"status":"committed","analysis":review})))
    }
}

#[derive(Default)]
pub(super) struct Apply {
    owners: Owners,
    index: usize,
    verifying: bool,
    enrichment_index: usize,
    rpc: Rpc,
}
impl Apply {
    pub(super) fn denied_action(&self, d: &Draft) -> Option<Value> {
        if let Some(e) = d.selected_entities().nth(self.index) {
            let method = if self.verifying {
                "get-discovered"
            } else {
                discovery::CREATE
            };
            return Some(json!({"label":e.label,"method":method}));
        }
        let extra = d
            .selected_entities()
            .flat_map(|e| e.enrichments.values())
            .nth(self.enrichment_index)?;
        Some(json!({"label":extra.label,"method":discovery::ENRICH}))
    }

    pub(super) fn advance(&mut self, d: &Draft, ids: &Reserved) -> R<bool> {
        if !self.owners.check(d)? {
            return Ok(false);
        }
        let Some(e) = d.selected_entities().nth(self.index) else {
            let mut extras = d
                .selected_entities()
                .zip(&ids.entities)
                .flat_map(|(e, id)| e.enrichments.values().map(move |extra| (id, extra)));
            let Some((id, extra)) = extras.nth(self.enrichment_index) else {
                return Ok(true);
            };
            if self.rpc.target.is_none() {
                let peer = runtime_context::resolve_provider(
                    discovery::ENRICHER,
                    1,
                    &extra.instance,
                    &extra.component,
                )
                .map_err(|_| "missing-contributor")?
                .ok_or("missing-contributor")?;
                self.rpc.target = Some(caller(&peer));
            }
            let request = json!({"method":discovery::ENRICH,"itemId":id,"fields":extra.fields});
            if let Some(reply) =
                self.rpc
                    .advance(discovery::ENRICHER, 1, discovery::ENRICH_POINT, request)?
            {
                if reply["status"] != "committed" || reply["itemIds"] != json!([id]) {
                    return Err("invalid-owner-response");
                }
                self.rpc = Rpc::default();
                self.enrichment_index += 1;
            }
            return Ok(false);
        };
        let id = ids.entities[self.index];
        if self.rpc.target.is_none() {
            let peer = runtime_context::resolve_provider(
                discovery::CONTRACT,
                1,
                &e.instance,
                &e.component,
            )
            .map_err(|_| "missing-contributor")?
            .ok_or("missing-contributor")?;
            self.rpc.target = Some(caller(&peer));
        }
        let request = if self.verifying {
            json!({"method":"get-discovered","itemId":id})
        } else {
            json!(discovery::Request::BeginEnsureDiscovered {
                item_id: id,
                name: e.name.clone(),
                description: e.description.clone(),
                fields: e.fields.clone()
            })
        };
        if let Some(value) = self
            .rpc
            .advance(discovery::CONTRACT, 1, discovery::POINT, request)?
        {
            if self.verifying {
                if value["itemId"] != json!(id) || value["name"] != e.name {
                    return Err("conflicting-initialization");
                }
                self.index += 1;
            }
            self.rpc = Rpc::default();
            self.verifying = !self.verifying;
        }
        Ok(false)
    }
}
