#!/usr/bin/env bash
# npm development commands share a disposable, checkout-local Host home.
# An explicitly selected --home or RINTAWA_HOME always wins.
set -euo pipefail
kit_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export RINTAWA_HOME="${RINTAWA_HOME:-$kit_root/target/dev-home}"
exec "$kit_root/scripts/rintawa-local" "$@"
