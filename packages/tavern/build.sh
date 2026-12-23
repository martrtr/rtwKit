#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repository_root"
layout="packages/tavern/build/rtw"
mkdir -p "$layout"
cargo build --locked --release --target wasm32-unknown-unknown -p rintawa-tavern
build_target="${CARGO_TARGET_DIR:-$repository_root/target}"
cargo run --quiet --locked -p rtwkit-componentize -- "$build_target/wasm32-unknown-unknown/release/rintawa_tavern.wasm" "$layout/backend.wasm"
cargo run --quiet --locked -p rintawa-tavern --example portability > "$layout/world-portability.json"
cp packages/tavern/manifest.toml packages/tavern/rtw.toml "$layout/"
cp LICENSE "$layout/"
