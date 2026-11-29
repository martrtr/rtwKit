#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repository_root"
layout="packages/narrative-policy/build/rtw"
mkdir -p "$layout"
cargo build --locked --release --target wasm32-unknown-unknown -p rintawa-narrative-policy
build_target="${CARGO_TARGET_DIR:-$repository_root/target}"
cargo run --quiet --locked -p rtwkit-componentize -- "$build_target/wasm32-unknown-unknown/release/rintawa_narrative_policy.wasm" "$layout/backend.wasm"
cp packages/narrative-policy/manifest.toml packages/narrative-policy/rtw.toml LICENSE "$layout/"
