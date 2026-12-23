use super::*;

/// Resolve one native greeting without copying the Tavern source or Character storage.
pub(super) struct OpeningWork {
    pub(super) conversation_id: Uuid,
    requested: Option<String>,
    revision: String,
    head: Option<Uuid>,
    profile: Profile,
    world: World,
    document: Document,
    options: Option<Vec<Opening>>,
    names: Option<(String, String)>,
    next: usize,
    selected: Option<(String, String)>,
    allocated: Option<Vec<Uuid>>,
    rpc: Rpc,
    checked: bool,
}
impl OpeningWork {
    pub(super) fn new(
        conversation_id: Uuid,
        requested: Option<String>,
        revision: String,
        head: Option<Uuid>,
    ) -> R<Self> {
        let world = roles()?;
        let profile: Profile = decode(
            &load(&world.narrator_id.to_string(), PROFILE, false)?.ok_or("missing-narrator")?,
        )?;
        profile.validate()?;
        Ok(Self {
            conversation_id,
            requested,
            revision,
            head,
            profile,
            world,
            document: Document::default(),
            options: None,
            names: None,
            next: 0,
            selected: None,
            allocated: None,
            rpc: Rpc::default(),
            checked: false,
        })
    }
    fn done(&self) -> Value {
        json!({"status":"committed","conversationId":self.conversation_id,"itemIds":[self.conversation_id]})
    }
    pub(super) fn advance(&mut self) -> R<Option<Value>> {
        if !self.checked {
            let Some(result) = self.rpc.advance(
                "rintawa.chat",
                1,
                "rintawa/chat/v1",
                json!({"method":"recent","conversationId":self.conversation_id}),
            )?
            else {
                return Ok(None);
            };
            // The create workflow may be retried after the initial greeting committed.
            if self.requested.is_none() && result["conversation"]["lastEntryId"] != Value::Null {
                return Ok(Some(self.done()));
            }
            if result["conversation"]["revision"] != self.revision
                || result["conversation"]["lastEntryId"] != json!(self.head)
            {
                return Err("stale-context");
            }
            if self.requested.is_some()
                && (result["older"] != Value::Null
                    || result["items"]
                        .as_array()
                        .is_none_or(|rows| rows.len() != 1))
            {
                return Err("opening-closed");
            }
            self.checked = true;
        }
        if self.options.is_none() {
            let Some(reference) = &self.profile.openings_ref else {
                return if self.requested.is_none() {
                    Ok(Some(self.done()))
                } else {
                    Err("invalid-opening")
                };
            };
            let Some(bytes) = self
                .document
                .read(reference, "application/json", 4 * 1024 * 1024)?
            else {
                return Ok(None);
            };
            let options: Vec<Opening> =
                serde_json::from_slice(&bytes).map_err(|_| "invalid-opening")?;
            self.options = Some(
                options
                    .into_iter()
                    .filter(|o| {
                        !o.group_only
                            && o.text
                                .as_ref()
                                .is_some_and(|a| a.validate("text/plain", 16384).is_ok())
                            && self.requested.as_ref().is_none_or(|id| id == &o.id)
                    })
                    .collect(),
            );
        }
        let options = self.options.as_ref().unwrap();
        if options.is_empty() {
            return if self.requested.is_none() {
                Ok(Some(self.done()))
            } else {
                Err("invalid-opening")
            };
        }
        if self.names.is_none() {
            let Some(value)=self.rpc.advance("rintawa.character",2,"rintawa/character/v2",json!({"method":"get-actors","itemIds":[self.world.narrator_id,self.world.player_id]}))? else{return Ok(None)};
            let rows = value["items"]
                .as_array()
                .ok_or("invalid-character-response")?;
            let name = |id: Uuid| -> R<String> {
                rows.iter()
                    .find(|r| r["actorId"] == json!(id))
                    .and_then(|r| r["name"].as_str())
                    .map(str::to_owned)
                    .ok_or("missing-character")
            };
            self.names = Some((name(self.world.narrator_id)?, name(self.world.player_id)?));
        }
        let (name, user) = self.names.as_ref().unwrap();
        if self.selected.is_none() {
            let Some(option) = options.get(self.next) else {
                return if self.requested.is_none() {
                    Ok(Some(self.done()))
                } else {
                    Err("invalid-opening")
                };
            };
            let Some(bytes) =
                self.document
                    .read(option.text.as_ref().unwrap(), "text/plain", 16384)?
            else {
                return Ok(None);
            };
            let raw = String::from_utf8(bytes).map_err(|_| "invalid-opening")?;
            let text = expand(
                &raw,
                self.profile
                    .prompt_name
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .unwrap_or(name),
                user,
                "",
            );
            if text.trim().is_empty() || text.len() > 16384 {
                self.next += 1;
                return Ok(None);
            }
            self.selected = Some((option.id.clone(), text));
        }
        if self.allocated.is_none() {
            self.allocated = Some(ids(2)?);
        }
        let allocated = self.allocated.as_ref().unwrap();
        let (opening, text) = self.selected.as_ref().unwrap();
        if self.rpc.advance("rintawa.chat",1,"rintawa/chat/v1",json!({"method":"begin-select-opening","conversationId":self.conversation_id,"messageId":allocated[0],"entryId":allocated[1],"expectedConversationRevision":self.revision,"expectedLastEntryId":self.head,"openingId":opening,"text":text,"attribution":{"kind":"actor","actorId":self.world.narrator_id,"name":name,"generatedBy":null}}))?.is_some(){Ok(Some(self.done()))}else{Ok(None)}
    }
}
