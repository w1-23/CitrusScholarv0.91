# 架构与数据流

## 1. 进程与边界

```
┌──────────────────────── 用户机器 ────────────────────────┐        ┌──────── 服务器 ────────┐
│ Electron 主进程                                          │        │ FastAPI 网关 :8083    │
│  ├─ Pi SDK（Agent Loop / 会话 JSONL / 压缩 / 工具）      │  HTTPS │  ├─ /account/v1        │
│  ├─ 5 个远程工具（knowledge/source/web/academic）───────┼───────►│  ├─ /model/v1 → 上游模型│
│  ├─ 权限闸门（tool_call 拦截）                           │        │  ├─ /knowledge/v1      │
│  └─ 本地资料库 SQLite（仅文件元数据）                    │        │  ├─ /web/v1            │
│ 渲染进程（React，contextIsolation，无 Node 权限）        │        │  └─ /release/v1        │
└──────────────────────────────────────────────────────────┘        └────────────────────────┘
                                                                      │ 知识索引（SQLite FTS5+向量）
                                                                      │ E5 ONNX（GPU/CPU）
                                                                      │ 扩写/重排模型
```

- 服务器**不运行**用户级 Agent、工作流或沙箱任务；只做推理与检索。
- 渲染进程通过 `preload` 暴露的受控 IPC 与主进程通信，`nodeIntegration=false`、`contextIsolation=true`。

## 2. Agent 内核

`apps/desktop/electron/pi/kernel.ts`

- 一个会话 = 一个 Pi `AgentSession` = 一个工作目录 `CitrusScholarData/workspace/<id>/{inputs,scratch,outputs}`。
- 会话持久化由 Pi `SessionManager` 写 JSONL（`.runtime` 之外的 `CitrusScholarData/pi`），客户端只维护 `conversations.json` 索引。
- 事件（`message_update / tool_execution_start|end / compaction_* / agent_settled`）归一化后经 IPC 推给渲染层；上下文环读取 `session.getContextUsage()`，不做二次计算。
- 模型来源：登录后从 `/model/v1/catalog` 生成 Pi `models.json`，`baseUrl` 指向网关，`apiKey` 是用户 JWT；
  网关再以服务器侧 `OPENCODE_API_KEY` 调 OpenCode Go，并把 `x-citrus-session` 转发为 `x-opencode-session`。

## 3. 工具与引用

`apps/desktop/electron/pi/tools.ts`

| 工具 | 行为 |
|------|------|
| `knowledge_search` | 调 `/knowledge/v1/search`，把结果转成 `[1]…[n]` 证据块；内部 id 放进 `details.citations` |
| `source_read` | 按编号回读该片段上下文与高亮区间 |
| `deepseek_search` / `deepseek_fetch` | 联网检索与正文抓取（服务端 SSRF 校验） |
| `academic_search` | OpenAlex / Crossref / Europe PMC / PubMed |

引用闭环：`[n]` 胶囊 → `details.citations[n]` → `/knowledge/v1/sources/{id}/chunks/{chunk}` → 原文 + `highlight_start/end`。
模型上下文里永远没有 `cite_/doc_/chk_` 这类内部 ID，因此回答无法泄露它们（验收脚本会检查）。

## 4. 知识检索链路（RAGFlow 唯一）

```
Pi 主 Agent（理解意图、生成英文科研查询）
        │  POST /knowledge/v1/search {query, limit, filters}
        ▼
FastAPI 网关 ── 认证 / 审计 / 引用映射 ──► RAGFlow
                                          POST /api/v1/retrieval
                                          (dataset_ids, cross_languages,
                                           rerank_id, keyword, similarity_threshold)
        ◄── chunks(content, document_id, similarity, positions)
        │
        ├─ 用 .runtime/ragflow-map.sqlite3 把 document_id 映射回原始 Markdown
        └─ 在原文件中精确定位片段 → char_start/char_end（located 标志）
```

- **没有第二个检索引擎**：本地 BM25/E5 代码已归档，不参与运行；RAGFlow 不可用时接口返回 503。
- 入库：`tools/ragflow_ingest.py` 上传原始 Markdown → 触发官方解析 → 轮询 → 写映射表（可续跑）。
- 跨语言：依赖 RAGFlow `cross_languages` 与 Pi 生成的英文查询；服务端不自行改写语义。
- 引用：`source_id/chunk_id` 只在工具 details 与网关内部使用；模型只看到 `[n]`。

## 5. 存储

| 数据 | 位置 | 说明 |
|------|------|------|
| 会话 | `CitrusScholarData/pi/sessions/*.jsonl` | Pi 原生格式，客户端不重复存储 |
| 资料库 | `CitrusScholarData/library.sqlite3` | 只存文件名/路径/哈希/大小 |
| 账号、用量、审计 | `.runtime/app.sqlite3` | 仅服务器；仓储层可替换为 PostgreSQL |
| 知识索引 | `.runtime/knowledge/knowledge.sqlite3` | 源文档 + 片段 + 向量 |
| 密钥 | `.runtime/env`（0600） | 不入库、不下发 |
| 发布包 | `.runtime/releases/` | AppImage + manifest + sha256 |

## 6. 失败与回滚

- 网关 `Restart=on-failure`，启动即校验索引与密钥文件。
- 上游模型失败 → `/model/v1` 返回 502/503 并断流，前端显示错误，不产生假回答。
- 知识索引为空 → `/knowledge/v1/health` 报 `empty`，检索返回空列表而不是编造。
- 桌面更新：`/release/v1/latest` 给出版本、sha256、URL；安装包保留旧版本以便回退。
