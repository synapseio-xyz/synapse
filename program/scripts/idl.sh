#!/usr/bin/env bash
# IDL freeze. program/idl/ holds the canonical IDL and TypeScript types.
# sdk/src/ vendors byte-identical copies.
#
#   scripts/idl.sh sync   copy target/ (after `anchor build`) to idl/ and sdk/src/
#   scripts/idl.sh check  fail if target/, idl/ and sdk/src/ disagree
#   scripts/idl.sh copies fail if idl/ and sdk/src/ disagree (no build needed)
set -euo pipefail
cd "$(dirname "$0")/.."

GEN_JSON=target/idl/synapse.json
GEN_TS=target/types/synapse.ts
IDL_JSON=idl/synapse.json
IDL_TS=idl/synapse.ts
SDK_JSON=../sdk/src/idl.json
SDK_TS=../sdk/src/synapse.ts

same() {
  if ! cmp -s "$1" "$2"; then
    echo "IDL drift: $1 and $2 differ." >&2
    diff -u "$2" "$1" | head -60 >&2 || true
    return 1
  fi
}

case "${1-}" in
  sync)
    test -f "$GEN_JSON" && test -f "$GEN_TS" || { echo "Run anchor build first." >&2; exit 1; }
    cp "$GEN_JSON" "$IDL_JSON"; cp "$GEN_TS" "$IDL_TS"
    cp "$GEN_JSON" "$SDK_JSON"; cp "$GEN_TS" "$SDK_TS"
    echo "Synced IDL $(node -p "require('./$IDL_JSON').metadata.version") to idl/ and sdk/src/."
    echo "If the interface changed, bump the crate version and add an entry to docs/IDL_CHANGELOG.md."
    ;;
  check)
    test -f "$GEN_JSON" && test -f "$GEN_TS" || { echo "Run anchor build first." >&2; exit 1; }
    status=0
    same "$GEN_JSON" "$IDL_JSON" || status=1
    same "$GEN_TS" "$IDL_TS" || status=1
    same "$IDL_JSON" "$SDK_JSON" || status=1
    same "$IDL_TS" "$SDK_TS" || status=1
    version="$(node -p "require('./$IDL_JSON').metadata.version")"
    if ! grep -q "^## ${version}\b" ../docs/IDL_CHANGELOG.md; then
      echo "docs/IDL_CHANGELOG.md has no '## ${version}' entry." >&2
      status=1
    fi
    if [[ $status -ne 0 ]]; then
      echo "Fix: cd program && anchor build && npm run sync-idl, then commit idl/ and sdk/src/." >&2
      exit 1
    fi
    echo "IDL ${version} matches the build, idl/ and sdk/src/."
    ;;
  copies)
    same "$IDL_JSON" "$SDK_JSON"
    same "$IDL_TS" "$SDK_TS"
    echo "sdk/src/ matches program/idl/."
    ;;
  *)
    echo "usage: scripts/idl.sh sync|check|copies" >&2
    exit 2
    ;;
esac
