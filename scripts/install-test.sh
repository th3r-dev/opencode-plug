#!/usr/bin/env bash
set -euo pipefail

spec="${1:?usage: scripts/install-test.sh <plugin spec, like github:owner/repo#commit>}"
seconds="${INSTALL_TEST_SECONDS:-60}"

work="$(mktemp -d)"
export XDG_CONFIG_HOME="$work/config" XDG_DATA_HOME="$work/data" XDG_STATE_HOME="$work/state" XDG_CACHE_HOME="$work/cache"
trap 'opencode service stop >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
mkdir -p "$XDG_CONFIG_HOME/opencode" "$work/project"
cd "$work/project"

cat > "$XDG_CONFIG_HOME/opencode/opencode.json" <<'JSON'
{
  "model": "demo/first",
  "providers": {
    "demo": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://127.0.0.1:9/v1", "apiKey": "none" },
      "models": { "first": { "name": "First" }, "second": { "name": "Second" } }
    }
  }
}
JSON

port="$(node -e 'const s = require("net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close() })')"
opencode service set port "$port" >/dev/null

wait_for() {
  local label="$1" deadline=$((SECONDS + seconds))
  shift
  until "$@" >/dev/null 2>&1; do
    if ((SECONDS >= deadline)); then
      echo "FAIL $label"
      opencode plugin list || true
      exit 1
    fi
    sleep 1
  done
  echo "ok   $label"
}

has_plugin() { opencode plugin list | grep -q '^opencode-plug '; }
has_command() {
  local name="$1"
  opencode api command.list | jq -e --arg name "$name" 'any(.data[]; .name == $name)'
}
has_model() {
  local model="$1"
  opencode models | grep -qx "$model"
}
session_model() {
  local id="$1"
  opencode api session.get --param sessionID="$id" | jq -r '(.data // .).model | "\(.providerID)/\(.id)"'
}

opencode plugin add "$spec"
wait_for "plugin is listed" has_plugin
for name in model model-add model-edit model-delete; do wait_for "/$name is available" has_command "$name"; done
wait_for "demo models are listed" has_model demo/second

session="$(opencode api session.create --data '{"model":{"providerID":"demo","id":"first"}}' | jq -r '(.data // .).id')"
opencode api session.command --param sessionID="$session" --data '{"name":"model","text":"demo/second"}' >/dev/null
actual="$(session_model "$session")"
if [[ "$actual" != demo/second ]]; then
  echo "FAIL /model demo/second left the session on $actual"
  exit 1
fi
echo "ok   /model switches the session"
