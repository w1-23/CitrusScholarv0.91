# CitrusScholar V3 部署

## 组成

| 单元 | 端口 | 职责 |
|------|------|------|
| `citrusscholar-v3-gateway` | 127.0.0.1:8083 | 账号 / 模型代理 / 知识检索 / 网络与学术检索 / 更新发布 |
| `citrusscholar-v3-desktop` | 本机 | Electron 桌面端，内置 Pi SDK 内核 |

V1（8060/8061/8062）、V2（8071/8072）与 Workbench 不受影响。

## 首次安装

```bash
cd ~/piScholar/CitrusScholar-v3
./deploy/install.sh
```

`install.sh` 会：

1. 校验 `.runtime/env` 与 `.runtime/models.json`；
2. 安装并启动 user 服务；
3. 打印管理员初始密码文件位置（`.runtime/bootstrap-admin.txt`，0600）。

## 环境变量（`.runtime/env`，0600）

| 变量 | 说明 |
|------|------|
| `CITRUS_UPSTREAM_BASE` / `CITRUS_UPSTREAM_KEY` | LiteLLM 或 OpenAI 兼容上游；密钥只在服务器 |
| `CITRUS_V3_EMBED_MODEL` / `CITRUS_V3_EMBED_DEPS` | 本地 E5 ONNX 快照与依赖目录 |
| `CITRUS_V3_EMBED_DEVICE` | `cuda` 或 `cpu` |
| `CITRUS_V3_KNOWLEDGE_ENGINE` | `local`（内置混合检索）或 `ragflow` |
| `CITRUS_V3_RAGFLOW_BASE` / `_KEY` / `_DATASET` | RAGFlow 适配器参数 |
| `CITRUS_V3_DEEPSEEK_KEY` | 联网搜索/抓取密钥；缺失时接口返回 503 |
| `CITRUS_V3_INVITE_REQUIRED` | 默认 `1`，邀请制注册 |
| `CITRUS_V3_DAILY_TOKEN_LIMIT` | 每位用户每日 token 上限，`0` 表示不限 |

## 知识库

```bash
. .venv/bin/activate
export PYTHONPATH=server
python tools/build_knowledge.py --version corpus-2026-11-v1      # 全量，增量可重跑
python tools/build_knowledge.py --limit 100                      # 抽样
```

索引写入 `.runtime/knowledge/knowledge.sqlite3`（源文档表 + FTS5 + 向量）。
检索结果始终带 `source_id / chunk_id / char_start / char_end`，可回查原文。

## 健康检查

```bash
curl -fsS http://127.0.0.1:8083/health
systemctl --user status citrusscholar-v3-gateway
```

## 桌面端

```bash
cd apps/desktop
npm run build && npm start          # 开发机
npm run package                     # Linux AppImage
```

桌面端首次启动后填写服务器地址（默认 `http://127.0.0.1:8083`，通过 SSH 转发到达），
用邀请码注册或管理员账号登录。
