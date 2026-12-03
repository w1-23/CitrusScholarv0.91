#!/usr/bin/env bash
# Run LiteLLM proxy (Python package, no Docker) in front of OpenCode Go.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
VENV="$ROOT/.runtime/litellm-venv"
PORT="${LITELLM_PORT:-4000}"

[[ -n "${OPENCODE_API_KEY:-}" ]] || { echo "缺少 OPENCODE_API_KEY" >&2; exit 1; }
[[ -n "${LITELLM_MASTER_KEY:-}" ]] || export LITELLM_MASTER_KEY="sk-citrus-$(openssl rand -hex 12)"

if [[ ! -x "$VENV/bin/litellm" ]]; then
  "$ROOT/.venv/bin/python" -m venv "$VENV"
  "$VENV/bin/pip" install --upgrade pip >/dev/null
  "$VENV/bin/pip" install "litellm[proxy]>=1.60" >/dev/null
fi

exec "$VENV/bin/litellm" --config "$ROOT/deploy/litellm/config.yaml" --host 127.0.0.1 --port "$PORT"
