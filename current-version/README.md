# 当前版本（PiScholar v3 corpus 网关副本）

这是**当前在生产运行的版本**：`CitrusScholar-v3-corpus`，监听 `127.0.0.1:8093`，
作为 PiScholar 与自进化库（SelfCorpus）之间的网关副本。原版 `CitrusScholar-v3`（8083）保持只读、未改动。

## 它做了什么

1. 接收客户端检索请求，`academic_search` / `web_browse` / `source_read` 事件按需转发给 SelfCorpus；
2. 检索时只查白名单内的文档（`document_ids`），避免未发布内容泄漏；
3. 30 秒缓存发布清单，通过服务令牌与 SelfCorpus 同步。

## 目录

| 路径 | 说明 |
|---|---|
| `server/` | FastAPI 服务端（网关主体） |
| `apps/desktop/` | Electron 桌面端源码（不含 `node_modules`、打包产物） |
| `deploy/` | systemd 单元、安装脚本、网关服务配置样例 |
| `docs/` | 设计文档与对接说明 |
| `tools/` | 运维脚本 |
| `spikes/` | 早期验证代码 |
| `.runtime/overrides.example` | 运行期覆盖配置模板（令牌已清空） |

## 与 SelfCorpus 的关系

```
桌面端 / 客户端
      │
      ▼
PiScholar 网关（本目录，:8093）── 服务令牌 ──▶ SelfCorpus（:8084）
      │                                            │
      └────── RAGFlow 检索（:9380）◀───────────────┘
```

- SelfCorpus 负责：候选队列 → 免费全文获取 → 许可 → 归一化 → 写入 RAGFlow → 发布清单；
- 本网关负责：把用户行为变成候选事件、把发布清单变成检索白名单。

## 运行

```sh
cp .runtime/overrides.example .runtime/overrides   # 填入 SELFCORPUS_TOKEN
systemctl --user start citrusscholar-corpus-copy
```

## 注意

- 本副本**不修改** PiScholar 核心（8083 那套）；
- 依赖 SelfCorpus 的服务令牌，令牌不入库，通过 `.runtime/overrides` 注入。
