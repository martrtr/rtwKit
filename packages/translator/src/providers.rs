use crate::{Batch, checked, valid_origin};
use Provider::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Copy, Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub enum Provider {
    Libre,
    Yandex,
    Google,
    GoogleWeb,
    YandexWeb,
    DeeplFree,
    Deepl,
    Azure,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub label: String,
    pub provider: Provider,
    pub endpoint: String,
    pub parameter: String,
    pub keyed: bool,
}
#[derive(Serialize, Deserialize, Clone)]
pub struct Connection {
    pub id: String,
    pub config: Config,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub model_choice: Option<rintawa_inference_contracts::ModelChoice>,
    pub revision: String,
    pub primary: String,
    pub connections: Vec<Connection>,
}
impl Default for Catalog {
    fn default() -> Self {
        let mut catalog = Self {
            model_choice: None,
            revision: "initial".into(),
            primary: "googleweb".into(),
            connections: vec![Connection {
                id: "local".into(),
                config: Config {
                    label: "LibreTranslate".into(),
                    provider: Libre,
                    endpoint: "http://127.0.0.1:5000".into(),
                    parameter: String::new(),
                    keyed: false,
                },
            }],
        };
        catalog.include_presets();
        catalog
    }
}
impl Catalog {
    // Saved connections take precedence. Reading a catalog never writes preferences.
    pub fn include_presets(&mut self) {
        for (provider, id, label, endpoint) in [
            (
                YandexWeb,
                "yandexweb",
                "Yandex Translate",
                "https://translate.yandex.net",
            ),
            (
                GoogleWeb,
                "googleweb",
                "Google Translate",
                "https://translate.google.com",
            ),
        ] {
            if !self
                .connections
                .iter()
                .any(|c| c.config.provider == provider)
            {
                self.connections.insert(
                    0,
                    Connection {
                        id: id.into(),
                        config: Config {
                            provider,
                            label: label.into(),
                            endpoint: endpoint.into(),
                            parameter: String::new(),
                            keyed: false,
                        },
                    },
                );
            }
        }
    }

    /// The initial example on port 5000 has no consent until explicitly saved.
    pub fn local_origins(&self) -> std::collections::BTreeSet<&str> {
        self.connections
            .iter()
            .filter(|c| c.id != "local" && c.config.endpoint.starts_with("http://"))
            .map(|c| c.config.endpoint.as_str())
            .collect()
    }
    pub fn validate(&self) -> Result<(), &'static str> {
        if self
            .model_choice
            .as_ref()
            .is_some_and(|choice| !choice.valid() || choice.connection_id.is_none())
        {
            return Err("invalid-model");
        }
        if self
            .connections
            .iter()
            .filter(|c| !c.config.provider.keyless())
            .count()
            > 24
            || self.connections.len() > 26
        {
            return Err("limit-exceeded");
        }
        if !self.primary.is_empty()
            && self.primary != "ai"
            && !self.connections.iter().any(|c| c.id == self.primary)
        {
            return Err("configuration-changed");
        }
        for (i, c) in self.connections.iter().enumerate() {
            if c.id.is_empty()
                || c.id == "ai"
                || !c.id.bytes().all(|b| b.is_ascii_alphanumeric())
                || self.connections[..i].iter().any(|p| p.id == c.id)
            {
                return Err("invalid-configuration");
            }
            c.config.validate()?;
        }
        Ok(())
    }
    pub fn resolve(&self, b: &Batch) -> Result<&Connection, &'static str> {
        self.connections
            .iter()
            .find(|c| {
                Some(&c.id) == b.connection.as_ref()
                    && Some(&c.config.endpoint) == b.endpoint.as_ref()
                    && Some(&self.revision) == b.revision.as_ref()
            })
            .ok_or("configuration-changed")
    }
}
pub struct Post<T = Value> {
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: T,
}
pub type TranslationPost = (Post<Vec<u8>>, usize);

impl Provider {
    pub fn keyless(self) -> bool {
        matches!(self, GoogleWeb | YandexWeb)
    }
}

impl Config {
    pub fn validate(&self) -> Result<(), &'static str> {
        let fixed = match self.provider {
            Yandex => "https://translate.api.cloud.yandex.net",
            Google => "https://translation.googleapis.com",
            GoogleWeb => "https://translate.google.com",
            YandexWeb => "https://translate.yandex.net",
            DeeplFree => "https://api-free.deepl.com",
            Deepl => "https://api.deepl.com",
            Azure => "https://api.cognitive.microsofttranslator.com",
            _ => "",
        };
        if !valid_origin(&self.endpoint)
            || (!fixed.is_empty()
                && (self.endpoint != fixed || self.keyed == self.provider.keyless()))
        {
            return Err("invalid-endpoint");
        }
        let p = &self.parameter;
        if self.label.trim().is_empty()
            || self.label.len() > 160
            || self.label.contains(char::is_control)
            || p.len() > 160
            || p.contains(char::is_control)
            || !match self.provider {
                Yandex | Azure => p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                _ => p.is_empty(),
            }
        {
            return Err("invalid-configuration");
        }
        Ok(())
    }
    pub fn requests(
        &self,
        batch: &Batch,
        key: &str,
        request_id: &str,
    ) -> Result<Vec<TranslationPost>, &'static str> {
        self.validate()?;
        let form = |path: &str, fields: Vec<(&str, &str)>| Post {
            url: format!("{}{path}", self.endpoint),
            headers: vec![("Content-Type", "application/x-www-form-urlencoded".into())],
            body: form_urlencoded::Serializer::new(String::new())
                .extend_pairs(fields)
                .finish()
                .into_bytes(),
        };
        match self.provider {
            GoogleWeb => {
                let language = |code: &str| {
                    if code == "zh" {
                        "zh-CN".to_owned()
                    } else {
                        code.to_owned()
                    }
                };
                let path = format!(
                    "/translate_a/single?client=gtx&dt=t&sl={}&tl={}",
                    language(&batch.source),
                    language(&batch.target)
                );
                Ok(batch
                    .texts
                    .iter()
                    .map(|text| (form(&path, vec![("q", text)]), 1))
                    .collect())
            }
            YandexWeb => {
                let languages = if batch.source == "auto" {
                    batch.target.clone()
                } else {
                    format!("{}-{}", batch.source, batch.target)
                };
                let mut fields = vec![("lang", languages.as_str())];
                fields.extend(batch.texts.iter().map(|text| ("text", text.as_str())));
                let path =
                    format!("/api/v1/tr.json/translate?ucid={request_id}&srv=android&format=text");
                Ok(vec![(form(&path, fields), batch.texts.len())])
            }
            _ => {
                let post = self.post(batch, key)?;
                Ok(vec![(
                    Post {
                        url: post.url,
                        headers: post.headers,
                        body: rintawa_execution_contracts::encode(&post.body)?,
                    },
                    batch.texts.len(),
                )])
            }
        }
    }
    fn post(&self, b: &Batch, key: &str) -> Result<Post, &'static str> {
        self.validate()?;
        if self.keyed && (key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic())) {
            return Err("credentials-required");
        }
        let mut headers = vec![("Content-Type", "application/json".into())];
        let mut url = self.endpoint.clone();
        let (s, t, q) = (&b.source, &b.target, &b.texts);
        let source = |mut v: Value, field: &str, code: String| {
            if s != "auto" {
                v[field] = json!(code);
            }
            v
        };
        let body = match self.provider {
            GoogleWeb | YandexWeb => return Err("invalid-request"),
            Libre => {
                url += "/translate";
                let mut v = json!({"q":q,"source":s,"target":t,"format":"text"});
                if self.keyed {
                    v["api_key"] = json!(key)
                }
                v
            }
            Google => {
                url += "/language/translate/v2";
                headers.push(("X-Goog-Api-Key", key.into()));
                source(
                    json!({"q":q,"target":t,"format":"text"}),
                    "source",
                    s.clone(),
                )
            }
            Yandex => {
                url += "/translate/v2/translate";
                headers.push(("Authorization", format!("Api-Key {key}")));
                let mut v = source(
                    json!({"texts":q,"targetLanguageCode":t}),
                    "sourceLanguageCode",
                    s.clone(),
                );
                if !self.parameter.is_empty() {
                    v["folderId"] = json!(self.parameter)
                }
                v
            }
            Deepl | DeeplFree => {
                url += "/v2/translate";
                headers.push(("Authorization", format!("DeepL-Auth-Key {key}")));
                let target = match t.as_str() {
                    "pt" => "PT-BR".into(),
                    "en" => "EN-US".into(),
                    _ => t.to_ascii_uppercase(),
                };
                source(
                    json!({"text":q,"target_lang":target}),
                    "source_lang",
                    s.to_ascii_uppercase(),
                )
            }
            Azure => {
                let azure = |v: &String| {
                    if v == "zh" {
                        "zh-Hans".to_owned()
                    } else {
                        v.clone()
                    }
                };
                url += &format!("/translate?api-version=3.0&to={}", azure(t));
                if s != "auto" {
                    url += &format!("&from={}", azure(s))
                }
                headers.push(("Ocp-Apim-Subscription-Key", key.into()));
                if !self.parameter.is_empty() {
                    headers.push(("Ocp-Apim-Subscription-Region", self.parameter.clone()))
                }
                Value::Array(q.iter().map(|text| json!({"Text":text})).collect())
            }
        };
        Ok(Post { url, headers, body })
    }
}
impl Provider {
    pub fn parse(self, bytes: &[u8], count: usize) -> Result<Vec<String>, &'static str> {
        let mut v: Value =
            rintawa_execution_contracts::decode(bytes).map_err(|_| "invalid-translation")?;
        let (rows, path) = match self {
            Libre => return checked(v["translatedText"].take(), count),
            YandexWeb if v["code"].as_u64() == Some(200) => {
                return checked(v["text"].take(), count);
            }
            YandexWeb if v["code"].as_u64() == Some(429) => {
                return Err("quota-exceeded");
            }
            YandexWeb => return Err("translation-rejected"),
            GoogleWeb => {
                let segments = v[0].as_array().ok_or("invalid-translation")?;
                let mut text = String::new();
                for segment in segments {
                    text.push_str(segment[0].as_str().ok_or("invalid-translation")?);
                }
                return checked(json!([text]), count);
            }
            Google => (&v["data"]["translations"], "/translatedText"),
            Yandex | DeeplFree | Deepl => (&v["translations"], "/text"),
            Azure => (&v, "/translations/0/text"),
        };
        let rows = rows.as_array().ok_or("invalid-translation")?;
        checked(
            Value::Array(
                rows.iter()
                    .map(|row| row.pointer(path).cloned().unwrap_or_default())
                    .collect(),
            ),
            count,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Engine;

    fn batch() -> Batch {
        Batch {
            engine: Engine::Connection,
            connection: Some("local".into()),
            revision: Some("initial".into()),
            endpoint: Some("http://127.0.0.1:5000".into()),
            source: "auto".into(),
            target: "pt".into(),
            texts: vec!["one".into(), "two".into()],
        }
    }
    fn config(provider: Provider, endpoint: &str, parameter: &str) -> Config {
        Config {
            provider,
            label: "Example".into(),
            endpoint: endpoint.into(),
            parameter: parameter.into(),
            keyed: true,
        }
    }
    #[test]
    fn presets_are_available_once_and_preserve_saved_choices() {
        let mut catalog = Catalog::default();
        catalog.validate().unwrap();
        for connection in catalog
            .connections
            .iter()
            .filter(|c| c.config.provider.keyless())
        {
            let mut b = batch();
            b.connection = Some(connection.id.clone());
            b.endpoint = Some(connection.config.endpoint.clone());
            let config = &catalog.resolve(&b).unwrap().config;
            assert!(!config.keyed);
            assert!(config.requests(&b, "", "test").is_ok());
        }
        catalog
            .connections
            .retain(|c| c.config.provider != YandexWeb);
        let google = catalog
            .connections
            .iter_mut()
            .find(|c| c.config.provider == GoogleWeb)
            .unwrap();
        google.id = "custom".into();
        google.config.label = "Saved".into();
        catalog.primary = google.id.clone();
        catalog.include_presets();
        catalog.include_presets();
        catalog.validate().unwrap();
        assert_eq!(catalog.connections.len(), 3);
        assert_eq!(catalog.primary, "custom");
        assert!(
            catalog
                .connections
                .iter()
                .any(|c| c.id == "custom" && c.config.label == "Saved")
        );
    }

    #[test]
    fn creation_access_only_includes_configured_loopback_origins() {
        let mut catalog = Catalog::default();
        assert!(catalog.local_origins().is_empty());
        for (id, endpoint) in [
            ("a", "http://localhost:5010"),
            ("b", "http://localhost:5010"),
            ("c", "https://example.org"),
        ] {
            catalog.connections.push(Connection {
                id: id.into(),
                config: config(Libre, endpoint, ""),
            });
        }
        assert_eq!(catalog.local_origins(), ["http://localhost:5010"].into());
    }
    #[test]
    fn ai_choice_round_trips_without_a_second_provider_config() {
        let mut catalog = Catalog::default();
        let id = "9b7870f5-0be8-43ea-8da1-d26dcd6bac51";
        let choice = json!({"connectionId":id,"model":"translation-model"});
        catalog.model_choice = Some(serde_json::from_value(choice.clone()).unwrap());
        catalog.validate().unwrap();
        let saved = serde_json::to_value(&catalog).unwrap();
        assert_eq!(saved["modelChoice"], choice);
        assert!(
            serde_json::from_value::<Catalog>(saved)
                .unwrap()
                .validate()
                .is_ok()
        );
        let selected = catalog.model_choice.as_mut().unwrap();
        selected.connection_id = None;
        assert_eq!(catalog.validate(), Err("invalid-model"));
        catalog.model_choice = None;
        catalog.validate().unwrap();
    }

    #[test]
    fn fixed_services_keep_keys_out_of_urls_and_detect_source() {
        for (provider, host, path, param, header, value) in [
            (
                Google,
                "translation.googleapis.com",
                "/language/translate/v2",
                "",
                "X-Goog-Api-Key",
                "fixture",
            ),
            (
                Yandex,
                "translate.api.cloud.yandex.net",
                "/translate/v2/translate",
                "folder",
                "Authorization",
                "Api-Key fixture",
            ),
            (
                DeeplFree,
                "api-free.deepl.com",
                "/v2/translate",
                "",
                "Authorization",
                "DeepL-Auth-Key fixture",
            ),
            (
                Deepl,
                "api.deepl.com",
                "/v2/translate",
                "",
                "Authorization",
                "DeepL-Auth-Key fixture",
            ),
            (
                Azure,
                "api.cognitive.microsofttranslator.com",
                "/translate?api-version=3.0&to=pt",
                "eastus",
                "Ocp-Apim-Subscription-Key",
                "fixture",
            ),
        ] {
            let mut c = config(provider, &format!("https://{host}"), param);
            let req = c.post(&batch(), "fixture").unwrap();
            assert_eq!(req.url, format!("https://{host}{path}"));
            assert!(req.headers.contains(&(header, value.into())));
            assert!(!req.body.to_string().contains("fixture"));
            match provider {
                Azure => {
                    assert_eq!(req.body, json!([{"Text":"one"},{"Text":"two"}]));
                    assert!(
                        req.headers
                            .contains(&("Ocp-Apim-Subscription-Region", "eastus".into()))
                    );
                }
                Google => assert_eq!(
                    req.body,
                    json!({"format":"text","q":["one","two"],"target":"pt"})
                ),
                Yandex => assert_eq!(
                    req.body,
                    json!({"folderId":"folder","texts":["one","two"],"targetLanguageCode":"pt"})
                ),
                _ => assert_eq!(
                    req.body,
                    json!({"text":["one","two"],"target_lang":"PT-BR"})
                ),
            }
            assert!(c.post(&batch(), "").is_err());
            c.endpoint = "https://example.org".into();
            assert!(c.validate().is_err());
        }
    }
    #[test]
    fn keyless_requests_preserve_order_and_send_text_only_in_the_body() {
        let mut batch = batch();
        batch.texts = vec!["a & b".into(), "Привет".into()];

        let mut google = config(GoogleWeb, "https://translate.google.com", "");
        google.keyed = false;
        let google_requests = google.requests(&batch, "", "").unwrap();
        assert_eq!(google_requests.len(), 2);
        for ((post, count), original) in google_requests.iter().zip(&batch.texts) {
            assert_eq!(*count, 1);
            assert!(post.url.ends_with("?client=gtx&dt=t&sl=auto&tl=pt"));
            assert_eq!(
                form_urlencoded::parse(&post.body).last().unwrap(),
                ("q".into(), original.as_str().into())
            );
        }
        assert_eq!(
            GoogleWeb
                .parse(br#"[[["a"],[" b"]],null,"en"]"#, 1)
                .unwrap(),
            ["a b"]
        );
        assert!(GoogleWeb.parse(br#"[[[null]]]"#, 1).is_err());

        let mut yandex = config(YandexWeb, "https://translate.yandex.net", "");
        yandex.keyed = false;
        batch.source = "en".into();
        let requests = yandex.requests(&batch, "", "sample").unwrap();
        let (post, count) = &requests[0];
        assert_eq!(*count, 2);
        let fields: Vec<_> = form_urlencoded::parse(&post.body).collect();
        assert_eq!(
            fields,
            vec![
                ("lang".into(), "en-pt".into()),
                ("text".into(), "a & b".into()),
                ("text".into(), "Привет".into())
            ]
        );
        assert_eq!(
            YandexWeb
                .parse(br#"{"code":200,"text":["a","b"]}"#, 2)
                .unwrap(),
            ["a", "b"]
        );
        assert!(YandexWeb.parse(br#"{"code":200,"text":["a"]}"#, 2).is_err());
        assert!(
            YandexWeb
                .parse(br#"{"code":429,"text":["a","b"]}"#, 2)
                .is_err()
        );
        yandex.keyed = true;
        assert!(yandex.validate().is_err());
    }
    #[test]
    fn ordered_provider_responses_fail_closed() {
        for (provider, v) in [
            (Libre, json!({"translatedText":["a","b"]})),
            (
                Google,
                json!({"data":{"translations":[{"translatedText":"a"},{"translatedText":"b"}]}}),
            ),
            (
                Azure,
                json!([{"translations":[{"text":"a"}]},{"translations":[{"text":"b"}]}]),
            ),
            (Yandex, json!({"translations":[{"text":"a"},{"text":"b"}]})),
            (Deepl, json!({"translations":[{"text":"a"},{"text":"b"}]})),
        ] {
            let bytes = serde_json::to_vec(&v).unwrap();
            assert_eq!(provider.parse(&bytes, 2).unwrap(), ["a", "b"]);
            assert!(provider.parse(&bytes, 1).is_err());
            assert!(provider.parse(b"{}", 2).is_err());
        }
    }
    #[test]
    fn destinations_and_revisions_are_pinned() {
        let mut b = batch();
        let catalog = Catalog::default();
        let c = &catalog.resolve(&b).unwrap().config;
        let req = c.post(&b, "").unwrap();
        assert_eq!(
            req.body,
            json!({"q":["one","two"],"source":"auto","target":"pt","format":"text"})
        );
        b.endpoint = Some("https://other.example".into());
        assert!(catalog.resolve(&b).is_err());
        b = batch();
        b.revision = Some("stale".into());
        assert!(catalog.resolve(&b).is_err());
    }
}
