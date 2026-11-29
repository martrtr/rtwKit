//! Included by guests; native handoff is retried, the request body is never replayed.
use super::{host, transport};
use rintawa_domain_operations::{ReplyDelivery, ReplySlot};
#[derive(Default)]
pub struct Replies {
    slot: ReplySlot,
    reported: bool,
}
impl Replies {
    pub fn flush(&mut self) -> bool {
        let reported = &mut self.reported;
        let ready =
            self.slot.flush(
                |handle, payload| match transport::reply_query(handle, payload) {
                    Ok(()) => ReplyDelivery::Sent,
                    Err(
                        error @ (transport::Error::Unavailable | transport::Error::LimitExceeded),
                    ) => {
                        if !*reported {
                            host::log(
                                host::LogLevel::Warn,
                                &format!("Deferring checked-out query reply {handle}: {error:?}"),
                            );
                            *reported = true;
                        }
                        ReplyDelivery::Retry
                    }
                    Err(_) => ReplyDelivery::Retired,
                },
            );
        if ready {
            self.reported = false
        }
        ready
    }
    pub fn send(&mut self, handle: u64, payload: Option<&[u8]>) -> bool {
        self.slot.store(handle, payload.map(<[u8]>::to_vec));
        self.flush()
    }
}
