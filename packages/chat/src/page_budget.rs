//! Exact compact-JSON byte accounting for bounded owner-local pages.
//! The caller reserves the non-array fields (including full cursors) once.
use serde_json::{Value, json};

pub(crate) struct PageBudget {
    bytes: usize,
    rows: usize,
}
impl PageBudget {
    pub fn new(empty_page: Value) -> Result<Self, &'static str> {
        Ok(Self {
            bytes: size(&json!({"ok":true,"value":empty_page}))?,
            rows: 0,
        })
    }
    /// An array changes by exactly the encoded row size plus one comma
    /// after the first row. No previous row is cloned or re-serialized.
    pub fn try_push(&mut self, row: &Value, limit: usize) -> Result<bool, &'static str> {
        let bytes = self
            .bytes
            .saturating_add(size(row)?)
            .saturating_add(usize::from(self.rows != 0));
        if bytes > limit {
            return Ok(false);
        }
        self.bytes = bytes;
        self.rows += 1;
        Ok(true)
    }
}
fn size(value: &Value) -> Result<usize, &'static str> {
    serde_json::to_vec(value)
        .map(|v| v.len())
        .map_err(|_| "unavailable")
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;
    #[test]
    fn exact_envelope_size_with_escaped_unicode_and_reserved_cursors() {
        let cursor = Uuid::from_u128(1);
        let empty =
            json!({"conversation":{"title":"\"世界\n"},"items":[],"head":cursor,"older":cursor});
        let mut budget = PageBudget::new(empty.clone()).unwrap();
        let mut rows = Vec::new();
        for n in 1..=32 {
            let row = json!({"entryId":Uuid::from_u128(n),"message":{"text":"\0\\\"🌧\n".repeat(n as usize)},"attribution":null});
            rows.push(row.clone());
            let mut page = empty.clone();
            page["items"] = json!(rows.iter().rev().collect::<Vec<_>>());
            page["older"] = json!(Uuid::from_u128(n));
            let exact = size(&json!({"ok":true,"value":page})).unwrap();
            assert!(!budget.try_push(&row, exact - 1).unwrap());
            assert!(budget.try_push(&row, exact).unwrap());
            assert_eq!(budget.bytes, exact);
        }
    }
}
