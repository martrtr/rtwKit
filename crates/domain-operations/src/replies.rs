//! One checked-out reply retained under temporary transport backpressure.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReplyDelivery {
    Sent,
    Retry,
    Retired,
}
#[derive(Default)]
pub struct ReplySlot {
    pending: Option<(u64, Option<Vec<u8>>)>,
}
impl ReplySlot {
    pub fn pending(&self) -> bool {
        self.pending.is_some()
    }
    /// Callers stop checking out requests while a reply is pending. There is no
    /// invocation replay and no unbounded application-side reply queue.
    pub fn store(&mut self, handle: u64, payload: Option<Vec<u8>>) {
        assert!(
            self.pending.is_none(),
            "flush pending reply before another checkout"
        );
        self.pending = Some((handle, payload));
    }
    pub fn flush(&mut self, mut deliver: impl FnMut(u64, Option<&[u8]>) -> ReplyDelivery) -> bool {
        let Some((handle, payload)) = &self.pending else {
            return true;
        };
        if deliver(*handle, payload.as_deref()) == ReplyDelivery::Retry {
            return false;
        }
        self.pending = None;
        true
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pressure_retries_the_same_reply_without_executing_the_request_again() {
        let mut slot = ReplySlot::default();
        slot.store(7, Some(b"accepted-token".to_vec()));
        for _ in 0..3 {
            assert!(!slot.flush(|h, p| {
                assert_eq!(h, 7);
                assert_eq!(p, Some(b"accepted-token".as_slice()));
                ReplyDelivery::Retry
            }));
        }
        assert!(slot.pending());
        assert!(slot.flush(|h, p| {
            assert_eq!(h, 7);
            assert_eq!(p, Some(b"accepted-token".as_slice()));
            ReplyDelivery::Sent
        }));
        assert!(!slot.pending());
    }
    #[test]
    fn retired_recipient_releases_the_cached_reply_and_next_request_can_proceed() {
        let mut slot = ReplySlot::default();
        slot.store(7, None);
        assert!(slot.flush(|_, p| {
            assert!(p.is_none());
            ReplyDelivery::Retired
        }));
        slot.store(8, Some(vec![]));
        assert!(slot.pending());
    }
}
