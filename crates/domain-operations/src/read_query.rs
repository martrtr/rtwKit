//! Cooperative query retry for explicitly read-only requests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReadFailure {
    Unavailable,
    Rejected,
    InvalidResponse,
}

#[derive(Debug, Default)]
pub struct ReadQuery {
    handle: Option<u64>,
    attempts: u8,
}
impl ReadQuery {
    const MAX_ATTEMPTS: u8 = 3;
    pub fn is_idle(&self) -> bool {
        self.handle.is_none() && self.attempts == 0
    }
    pub fn close(&mut self, close: impl FnOnce(u64)) {
        if let Some(handle) = self.handle.take() {
            close(handle);
        }
        self.attempts = 0;
    }
    fn unavailable(&self) -> Result<Option<Vec<u8>>, ReadFailure> {
        if self.attempts < Self::MAX_ATTEMPTS {
            Ok(None)
        } else {
            Err(ReadFailure::Unavailable)
        }
    }
    /// At most one admission or poll per tick. Only an unavailable transport or
    /// absent reply is retryable; returned payloads must be interpreted by the
    /// requesting domain. Callers retain their original cancellation/deadline.
    pub fn advance(
        &mut self,
        begin: impl FnOnce() -> Result<u64, ReadFailure>,
        poll: impl FnOnce(u64) -> Result<Option<Vec<Vec<u8>>>, ReadFailure>,
        close: impl FnOnce(u64),
    ) -> Result<Option<Vec<u8>>, ReadFailure> {
        if let Some(handle) = self.handle {
            let result = poll(handle);
            if matches!(&result, Ok(None)) {
                return Ok(None);
            }
            self.handle = None;
            close(handle);
            match result {
                Ok(Some(mut rows)) if rows.len() == 1 => {
                    self.attempts = 0;
                    Ok(rows.pop())
                }
                Ok(Some(rows)) if rows.is_empty() => self.unavailable(),
                Err(ReadFailure::Unavailable) => self.unavailable(),
                Err(error) => Err(error),
                _ => Err(ReadFailure::InvalidResponse),
            }
        } else {
            if self.attempts >= Self::MAX_ATTEMPTS {
                return Err(ReadFailure::Unavailable);
            }
            self.attempts += 1;
            match begin() {
                Ok(handle) => {
                    self.handle = Some(handle);
                    Ok(None)
                }
                Err(ReadFailure::Unavailable) => self.unavailable(),
                Err(error) => Err(error),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retries_unavailable_and_absent_reply_then_returns_payload() {
        let mut q = ReadQuery::default();
        let mut closed = vec![];
        for id in 1..=3 {
            assert_eq!(q.advance(|| Ok(id), |_| panic!(), |_| panic!()), Ok(None));
            let reply = match id {
                1 => Err(ReadFailure::Unavailable),
                2 => Ok(Some(vec![])),
                _ => Ok(Some(vec![b"reply".to_vec()])),
            };
            let actual = q.advance(
                || panic!(),
                |h| {
                    assert_eq!(h, id);
                    reply
                },
                |h| closed.push(h),
            );
            assert_eq!(
                actual,
                if id == 3 {
                    Ok(Some(b"reply".to_vec()))
                } else {
                    Ok(None)
                }
            );
        }
        assert_eq!(closed, vec![1, 2, 3]);
        assert!(q.is_idle());
    }
    #[test]
    fn bounded_unavailability_and_terminal_rejections() {
        let mut q = ReadQuery::default();
        for attempt in 1..=3 {
            assert_eq!(
                q.advance(|| Err(ReadFailure::Unavailable), |_| panic!(), |_| panic!()),
                if attempt == 3 {
                    Err(ReadFailure::Unavailable)
                } else {
                    Ok(None)
                }
            );
        }
        assert_eq!(
            q.advance(|| panic!(), |_| panic!(), |_| panic!()),
            Err(ReadFailure::Unavailable)
        );
        q.close(|_| panic!());
        assert_eq!(q.advance(|| Ok(42), |_| panic!(), |_| panic!()), Ok(None));
        assert_eq!(
            q.advance(
                || panic!(),
                |_| Err(ReadFailure::Rejected),
                |h| assert_eq!(h, 42)
            ),
            Err(ReadFailure::Rejected)
        );
        q.close(|_| panic!());
        assert!(q.is_idle());
    }
}
