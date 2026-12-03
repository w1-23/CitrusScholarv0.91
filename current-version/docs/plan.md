# CitrusScholar V3 正式实施计划（2026-11-29 决策版）

本文件是唯一权威计划。任何修改都必须在本文件上增量修订，不另起新计划。
状态标记：`DONE` 已实现并真实验证 · `BLOCKED` 缺凭证/权限，已实现待验证 · `TODO` 未开始。

## 0. 不可变更的决策（本次确认）

| # | 决策 |
|---|------|
| 1 | 知识检索只用 **RAGFlow 官方实现**；本地 BM25+E5 **已移除**，不保留自动 fallback |
| 2 | 模型供应商 **OpenCode Go**（`https://opencode.ai/inference/go/openai/v1`），默认 `deepseek-v4.1-flash`（= DeepSeek V4.1 Flash 1017，1M 上下文），保留 `x-opencode-session` |
| 3 | 联网只用 **DeepSeek Search/Fetch** 官方应用 API（`/v1/tools/search`、`/v1/tools/fetch`），密钥 `DEEPSEEK_API_KEY` |
| 4 | 数据库正式采用 **SQLite**（WAL + 外键 + 备份），**不引入 PostgreSQL** |
| 5 | 本地执行使用 **Pi 原生 Bash/文件/Python**；Apptainer 只评估本地隔离，不用于 RAGFlow |
| 6 | 桌面 Windows 在 Windows Runner 构建、macOS 在 macOS Runner 构建，保留 Linux AppImage |
| 7 | 不迁移旧账号、不引入 LangGraph/DeepAgents/远程 Worker、不重写 Pi 已有能力 |
| 8 | 四场景（数据审查/文献核验/科研绘图/科研诚信）+ 三个预装 Skill；检索不是可选场景 |
| 9 | 用户上传附件不进共享知识库 |

## 1. 阶段与状态

### P0 环境核查与备份 — DONE
- 备份：`backups/v3-20261129T122756/`（代码 122M、语料 41M、app.sqlite3、knowledge.sqlite3、env.copy、`MANIFEST.sha256`）
- 工具链：Node v22.20.0、uv 0.13.10、CPython 3.14.8
- 现状：网关 active，SQLite WAL，`/health` 如实报告三项集成是否配置

### P1 RAGFlow 官方知识库 — BLOCKED（Docker 权限）
已交付，等待权限后一条命令执行：
- `deploy/ragflow/up.sh`、`check.sh`（官方 compose，不改上游编排）
- `tools/ragflow_ingest.py`（上传→解析→轮询→映射表，可续跑）
- `tools/ragflow_verify.py`（中英文检索 + 引用字符区间回查）
- 网关：`RagflowEngine` 唯一引擎，未配置/不可用一律 **503**，绝不回退本地索引

验收标准：`ragflow_verify.py` 全绿；中文问题 → Pi 英文查询 → RAGFlow 命中英文文献；引用可定位原文。

### P2 模型网关（OpenCode Go） — DONE
已交付：
- `UpstreamGateway` 直连 OpenCode Go，转发 `x-opencode-session`（客户端 `x-citrus-session` 或稳定安装 ID）
- 档位：fast/standard=deepseek-v4.1-flash，deep=deepseek-v4-pro，1M 上下文
- `/model/v1/catalog` 暴露 `upstream.mode/configured/session_header`；`/model/v1/probe` 管理员探测
- LiteLLM 可选前置：`deploy/litellm/config.yaml` + `run.sh`（Python 包，无需 Docker），`CITRUS_V3_UPSTREAM_MODE=litellm`
- 密钥只在服务器 `.runtime/env`

验收结果（2026-11-29 12:39，真实调用）：
- `POST /admin/v1/probe` → `content="OK"`，上游 `deepseek-v4.1-flash`，usage 含 `opencode.billing_source=go`
- 带 `x-citrus-session: citrus-verify-001` 的对话返回「会话正常」；流式 21 个 SSE 帧；工具调用 1 个
- 桌面 Pi 内核（OpenCode Go）端到端：`ANSWER: 1+1=2`，零错误
- DONE：LiteLLM 前置对照（`docs/litellm-parity.md`）：直连与经 LiteLLM 均 200/"OK"，会话头到达上游

### P3 DeepSeek 联网 — DONE
已交付：官方 `/v1/tools/search`（rerank_score/snippet/summary/site_name/date/authority）与 `/v1/tools/fetch`（title/content）；无 Key 返回 503 `deepseek_unconfigured`。
验收结果（2026-11-29 12:39）：真实搜索返回 Wiley 论文（CsRIN4 编辑抗溃疡病）；`/v1/tools/fetch` 返回 example.com
本地化 Markdown（916 字符）。无 Key 时仍为 503（未伪造）。

### P4 账号与权限（SQLite）+ 管理员控制台 — DONE
- 邀请注册、JWT、角色、停用、日额度、审计日志（`audit_log`）
- WAL + 外键 + 备份脚本（`backups/`）
- DONE：管理员控制台 `/admin/v1/*`（overview / integrations 脱敏读写 / audit / usage / knowledge / probe）
  与桌面「系统管理」页面（用户启停、邀请码、审计、模型探测、集成状态）
- TODO：密钥轮换后的自动重启（当前返回 `restart_required`，由运维重启）

### P5 四场景 + 三 Skill + 会话指南 — DONE
- 场景入口：数据审查、文献核验、科研绘图、科研诚信（不再单列“科研检索”）
- Skill：`nature-figure`、`nature-ref-verifier`（+ `reference-verification`）、`data-audit` 已随包分发并落到 `CitrusScholarData/skills`
- 会话指南：`workspace/` 下 `.md` 自动列出，可插入会话
- DONE：输入区「科研场景」四个入口（数据审查/文献核验/科研绘图/科研诚信）注入场景提示；
  「插入会话指南」下拉读取 `CitrusScholarData/workspace/guides/*.md`（已预置 3 份）
- DONE（真实记录，2026-11-29）：
  - 数据审查：`tools/scenarios.mjs data-audit` → PASS，产出 `audit_report.md` / `audit_rules.py` / `audit_findings.json`
  - 科研绘图：PASS，产出 `figure.svg` / `figure.png` / `figure.pdf`
  - 文献核验：PASS，`academic_search` 真实核对三条参考文献，产出 `reference_report.md`
  - 科研诚信：PASS，串联 `knowledge_search`(503 如实处理) + `academic_search` + `deepseek_search`，产出 `integrity_report.md`
  - 修复：权限闸门把相对路径按会话工作区解析、允许 `/dev/null` 等标准汇；学术接口 404 不再中断工具

### P6 桌面端（用户端/管理员端） — 大部分 DONE
- 已有：Electron+React+TS、Pi 内核、引用胶囊、上下文环、资料库、主题、更新检查、Linux AppImage
- DONE：偏好（语言/篇幅/输出格式/引用样式）写入 Pi 原生 `AGENTS.md`；改密；管理员后台；
  场景入口与指南；上下文环显示真实 token 占比
- DONE：资料库搜索/筛选、图片与 CSV 表格预览（本地读取，不上传）；上下文用量面板（点击圆环展开）
- DONE：PDF 首页预览（renderer 内 pdfjs，本地字节，无上传）；已验证 `pages=1` 渲染成功
- DONE：一次性恢复码（8 个、生成即失效旧码、单码一次、重置密码；真实网关验证 200/200/401）
- DONE：Windows NSIS / macOS DMG 打包配置已写入 `electron-builder.yml`（待 Runner 构建）
- 构建：`.github/workflows/desktop.yml` 已就绪（ubuntu/windows/macos 矩阵）；需仓库与 Runner 权限触发

### P7 发布与验收 — 部分 DONE
- DONE：Linux AppImage 3.0.2、发布 manifest + sha256、应用内检查更新、验收脚本（pass/fail/blocked 三态）
- 当前真实结果：**20 pass / 0 fail / 5 blocked**（`.runtime/acceptance/20261129T132354.md`）
- TODO：Windows `.exe`、macOS `.dmg`（需 Runner）、干净系统安装测试、管理员手册

## 1.5 文档

- `docs/user-guide.md` 用户手册 · `docs/admin-guide.md` 管理员手册 · `docs/litellm-parity.md` 转发验证

## 2. 当前阻塞与所需输入

| 阻塞项 | 需要谁 | 解除后动作 |
|--------|--------|-----------|
| RAGFlow | 管理员：`sudo usermod -aG docker wangziqiang` 或提供可用 `DOCKER_HOST` + 镜像通道 | `deploy/ragflow/up.sh` → 写 `RAGFLOW_API_KEY` → `ragflow_ingest.py` → `ragflow_verify.py` |
| 模型 | 提供 `OPENCODE_API_KEY`（写入 `.runtime/env`） | `/model/v1/probe` → 桌面端到端 |
| 联网 | 提供 `DEEPSEEK_API_KEY` | 真实搜索/抓取验收 |
| 安装包 | GitHub 仓库 + Runner 权限/签名证书 | 触发 Windows/macOS 工作流 |

## 3. 每阶段验证记录

所有证据写入 `.runtime/acceptance/`：
- `acceptance.py` 三态报告（本次：14/0/9）
- `ragflow-verify-*.json`（RAGFlow 就绪后生成）
- `pytest` 13 项（账号/权限/契约/503 语义/会话头）
- 备份 `MANIFEST.sha256`
