#!/usr/bin/env bash
set -euo pipefail
example_root="$(cd "$(dirname "$0")" && pwd)"
repository_root="$(cd "$example_root/../.." && pwd)"
cd "$repository_root"
cargo build --offline --locked --release --target wasm32-unknown-unknown --target-dir "$repository_root/target" --manifest-path "$example_root/Cargo.toml"
mkdir -p "$example_root/build/rtw"
cargo run --offline --quiet --locked -p rtwkit-componentize -- "$repository_root/target/wasm32-unknown-unknown/release/rintawa_execution_actor_state_example.wasm" "$example_root/build/rtw/backend.wasm"
python3 "$example_root/package.py"
