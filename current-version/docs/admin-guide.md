# 管理员手册（CitrusScholar V3）

## 1. 角色与入口

| 角色 | 能做什么 |
|------|----------|
| `user` | 会话、四场景、资料库（纯本地）、偏好设置、改密 |
| `admin` | 以上全部 + 左侧「系统管理」：集成密钥（脱敏）、用户启停、邀请码、审计、模型探测、RAGFlow 状态 |

普通用户看不到「系统管理」；直接调用 `/admin/v1/*` 会被 403 拒绝（后端 RBAC，不依赖前端隐藏）。

## 2. 首次部署

```bash
cd ~/piScholar/CitrusScholar-v3
bash deploy/install.sh          # 安装并启动 8083 网关
cat .runtime/bootstrap-admin.txt  # 初始管理员密码（0600，登录后请修改）
```

## 3. 密钥维护

- 路径：管理员控制台 → 集成与密钥（只显示 `****后4位`）
- 也可直接编辑服务器 `.runtime/env`（0600），必填项：
  - `OPENCODE_API_KEY` — OpenCode Go 模型
  - `DEEPSEEK_API_KEY` — DeepSeek 搜索/抓取
  - `RAGFLOW_API_KEY` / `RAGFLOW_BASE` / `RAGFLOW_DATASET` — 知识库
- 控制台保存后返回 `restart_required: true`，执行：

```bash
systemctl --user restart citrusscholar-v3-gateway
```

## 4. RAGFlow 知识库

```bash
bash deploy/ragflow/up.sh        # 官方 compose（需 docker 组权限）
bash deploy/ragflow/check.sh
python tools/ragflow_ingest.py --dataset CitrusScholar --workers 4
python tools/ragflow_verify.py   # 中英文检索 + 引用字符区间
```

用户上传的附件**不会**进入共享知识库；共享语料只能由管理员通过上述流程维护。

## 5. 日常运维

```bash
systemctl --user status citrusscholar-v3-gateway
curl -fsS http://127.0.0.1:8083/health
python tools/acceptance.py            # pass / fail / blocked 三态
python tools/scenarios_all.sh         # 四场景回归
ls .runtime/acceptance/ | tail
```

备份：`backups/v3-<时间戳>/`（代码、语料、数据库、env、sha256 清单）。

## 6. 发布桌面端

```bash
cd apps/desktop && npm run build && npm run package     # Linux AppImage
python tools/publish_release.py apps/desktop/release/CitrusScholar-<ver>-x86_64.AppImage --version <ver>
```

Windows/macOS 由 `.github/workflows/desktop.yml` 在原生 Runner 构建。

## 7. 故障排查

| 现象 | 处理 |
|------|------|
| `/knowledge/v1/*` 503 `ragflow_unconfigured` | 未配 RAGFlow；属预期，配置后重启 |
| `/model/v1/*` 503 `upstream_unconfigured` | `OPENCODE_API_KEY` 缺失 |
| `/web/v1/deepseek/*` 503 | `DEEPSEEK_API_KEY` 缺失（不会伪造结果） |
| 登录全部失效 | 管理员轮换了 JWT 密钥，重新登录即可 |
| 审计里出现 `admin.integration` | 有人通过控制台改过密钥配置 |
