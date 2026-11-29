//! Bounded execution service. Product semantics are supplied by owner adapters.
#[cfg(target_arch = "wasm32")]
mod execution_runtime;
pub mod runner;
