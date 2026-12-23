#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

find_node() {
  if [[ -n "${NODE_BIN:-}" && -x "${NODE_BIN}" ]]; then
    echo "${NODE_BIN}"
    return
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return
  fi
  local candidate
  for candidate in $(ls -1d "$HOME"/.local/share/nvm/v*/bin/node "$HOME"/.local/share/nvm/versions/node/*/bin/node 2>/dev/null | sort -Vr); do
    if [[ -x "$candidate" ]]; then
      echo "$candidate"
      return
    fi
  done
  return 1
}

NODE="$(find_node || true)"
if [[ -z "${NODE}" ]]; then
  echo "Could not find node. Set NODE_BIN=/path/to/node." >&2
  exit 1
fi

echo "== Node: $($NODE --version) =="
echo "== Syntax checks =="
"$NODE" --check server.mjs
for file in js/*.js sw.js scripts/*.mjs; do
  "$NODE" --check "$file"
done

echo "== Unit + server + PWA static tests =="
"$NODE" --test tests/domain.test.mjs tests/server.test.mjs tests/pwa.test.mjs

echo "== Headless browser smoke test =="
"$NODE" scripts/browser-smoke.mjs

echo "== All verification passed =="
