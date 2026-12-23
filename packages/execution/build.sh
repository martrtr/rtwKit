#!/usr/bin/env bash
set -euo pipefail
repository_root="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repository_root"
layout="packages/execution/build"
mkdir -p "$layout"
cargo build --locked --release --target wasm32-unknown-unknown -p rintawa-execution
build_target="${CARGO_TARGET_DIR:-$repository_root/target}"
cargo run --quiet --locked -p rtwkit-componentize -- "$build_target/wasm32-unknown-unknown/release/rintawa_execution.wasm" "$layout/backend.wasm"
cargo run --quiet --locked -p rintawa-execution --example portability > "$layout/world-portability.json"
npm run build --workspace @rintawa/execution
node scripts/assemble-web-package.mjs execution "$layout/backend.wasm" "$layout/world-portability.json"
