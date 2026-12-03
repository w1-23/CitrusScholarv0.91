#!/usr/bin/env bash
# Install and start the CitrusScholar V3 gateway as a systemd user service.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

[[ -s .runtime/env ]] || { echo "缺少 .runtime/env（参考 deploy/env.example）" >&2; exit 1; }
[[ -s .runtime/models.json ]] || { echo "缺少 .runtime/models.json" >&2; exit 1; }
[[ -x .venv/bin/python ]] || { echo "缺少 .venv，请先创建虚拟环境并安装依赖" >&2; exit 1; }

systemctl --user stop citrusscholar-v3-gateway 2>/dev/null || true
install -m 644 deploy/citrusscholar-v3-gateway.service "$HOME/.config/systemd/user/citrusscholar-v3-gateway.service"
systemctl --user daemon-reload
systemctl --user enable --now citrusscholar-v3-gateway
sleep 2
systemctl --user --no-pager status citrusscholar-v3-gateway | head -12
curl -fsS http://127.0.0.1:8083/health
echo
if [[ -s .runtime/bootstrap-admin.txt ]]; then
  echo "管理员初始密码写入 $ROOT/.runtime/bootstrap-admin.txt（0600，首次登录后请修改）"
fi
