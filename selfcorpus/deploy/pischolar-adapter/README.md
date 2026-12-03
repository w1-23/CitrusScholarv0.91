# PiScholar 边缘适配（副本验证版）

状态：**已在副本上实测通过，并已产出 CitrusScholarRSI 3.4.0 发行包；尚未应用到运行中的 8083 实例。**

- 2026-11-29 22:13 基于当时最新的 PiScholar 源码重建副本，补丁干净套用（9 个已存在文件 + 3 个新文件），
  `tsc` 两套配置通过；检索命中 Evolved 5 篇，候选转发 200。
- 旧副本人为保留在 `CitrusScholar-v3-corpus.old-2213` 作为回滚点。

## 做了什么

| 文件 | 改动 | 目的 |
|---|---|---|
| `server/app/services/corpus.py` | 新增 | 服务端桥接：候选转发、发布清单缓存（30s）、只按清单取文档 |
| `server/app/routers/corpus.py` | 新增 | `POST /corpus/v1/candidates`、`GET /corpus/v1/candidates/{id}`、`GET /corpus/v1/release` |
| `server/app/config.py` | +3 字段 | `corpus_base`、`corpus_token`（`repr=False`）、`ragflow_evolved_dataset` |
| `server/app/main.py` | 挂路由 | `corpus` 路由 + `/health` 增 `evolved_corpus_configured` |
| `server/app/knowledge/ragflow.py` | +参数 | `retrieve(..., document_ids=)`，空清单直接返回空 |
| `server/app/knowledge/engine.py` | 合并检索 | Core 结果 + 仅清单内的 Evolved 结果，按分数合并；Evolved 来源/片段回查 |
| `apps/desktop/electron/pi/corpus.ts` | 新增 | 论文识别（DOI/出版商域名）、事件构造、稳定 event_id、失败静默 |
| `apps/desktop/electron/pi/tools.ts` | 挂事件 | `web_browse` 成功且判定为论文 → `source_read`；`academic_search` → `source_discovered` |
| `apps/desktop/electron/{config.ts,pi/kernel.ts}` | 开关 | `candidateCollection` 设置项传入工具层 |
| `apps/desktop/src/{lib/types.ts,components/Settings.tsx}` | UI | “将阅读过的论文加入自进化库”开关，默认开启 |

关键约束：

- SelfCorpus 的 service token 只在 Gateway 内存/配置里，**不下发 Desktop**。
- 候选模型 `extra="forbid"`，聊天、附件、本地路径等字段会被 422 拒绝。
- Evolved 检索必然带 `document_ids` 白名单；清单为空时不查、不降级为全库。
- Evolved 文献没有本地 Markdown，因此 `located=False`、字符偏移为 0，但片段原文可回查。

## 实测记录（2026-11-29 21:26–21:29）

1. 副本 `/health`：`evolved_corpus_configured: true`。
2. 注册测试用户 → 登录拿到 JWT。
3. `POST /corpus/v1/candidates`（只给标题 “Response of PIP aquaporins…”）→
   `cand_9368cdf8…`、`job_1bc319ac…`。
4. SelfCorpus `cycle` 85 秒完成获取/解析/验证/发布 → `rel_b0696199…`，清单 3 篇。
5. 副本 `GET /corpus/v1/release` → 3 篇；检索 “PIP aquaporins cold stress citrus rootstocks” →
   **新论文以 0.761 排第一**（`source_type=evolved`），其余为 Core 结果。
6. `GET /knowledge/v1/sources/evo_…/chunks/…` 与 `/sources/evo_…` 均 200。

3. **Desktop 侧已接入**：`web_browse` 打开出版商/DOI 页面时上报 `source_read`（`read_scope=fulltext`），
   `academic_search` 上报 `source_discovered`；同一页面重复打开事件 ID 稳定，天然幂等；
   非论文页、关闭开关时不发送；发送失败静默，不影响研究回合。

## 部署方式（副本）

```sh
# 数据流：EnvironmentFile 先读现有 secrets，再用副本 overrides 覆盖端口/路径
cat .runtime/overrides      # SELFCORPUS_BASE/TOKEN、RAGFLOW_EVOLVED_DATASET、只读 Core 路径
systemctl --user status citrusscholar-corpus-copy   # 127.0.0.1:8093
```

- 副本复用现有 `.runtime/env` 的密钥（**不复制密钥文件**），Core 映射库与 Markdown 目录以只读路径引用。
- 副本有独立 SQLite、JWT key、bootstrap 管理员，互不影响。

## 应用到 8083 前必须确认

1. 8083 当前进程在 20:36 启动，之后 PiScholar 源码又有他人改动；先确认当前工作区状态，避免覆盖。
2. 需要把 `SELFCORPUS_BASE` / `SELFCORPUS_TOKEN` / `RAGFLOW_EVOLVED_DATASET` 写进正式 env。
3. Desktop 侧还未接入候选事件：`source_read` 目前只读 Core 片段，需要在阅读/引用后生成事件
   （下一步工作，同样先在副本里改）。
4. 建议先在 8083 灰度：`corpus` 路由默认可用，但 Evolved 只在清单非空时参与检索。
5. 副本的 Desktop 改动已通过 `tsc`（electron + renderer 两套）与独立 Node 逻辑测试；尚未启动 Electron GUI 做人工点检。

## CitrusScholarRSI 发行版（2026-11-30）

产品名/安装名/快捷方式/窗口标题统一为 `CitrusScholarRSI`，并做了数据隔离：

- 数据目录 `~/CitrusScholarRSIData`，配置 `~/.citrusscholar-rsi/storage.json`
- `appId` 仍为 `dev.citrusscholar.v3`，但独立 userData 使其可与现有 PiScholar 同时运行
- 产物：AppImage、Windows NSIS 安装包、macOS x64/arm64 `.app` zip（dmg 需 macOS）
- 详见 `deploy/release/README.md`
