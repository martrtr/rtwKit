//! Bounded execution service. Product semantics are supplied by owner adapters.
#[cfg(target_arch = "wasm32")]
mod execution_runtime;
#[cfg(any(target_arch = "wasm32", test))]
mod maintenance;
#[cfg(any(target_arch = "wasm32", test))]
mod profile_validation;
pub mod runner;

pub mod settings;
