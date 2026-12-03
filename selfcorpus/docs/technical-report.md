# SelfCorpus 自进化系统技术报告

更新：2026-12-02 ｜ 版本：2.0 ｜ 运行环境：`211.69.141.120`（Linux，systemd user units）

---

## 1. 一句话总览

PiScholar（CitrusScholarRSI）在**用户真正读了一篇论文**时发一个结构化事件；网关转发给 SelfCorpus；SelfCorpus 用免费来源找到合法全文、验许可、转成 Markdown、传进 RAGFlow；发布后网关按清单做白名单检索，用户下一轮提问就能检索到。

```
桌面端 → 网关 8093 → SelfCorpus 8084 → 免费来源 → 许可闸门 → RAGFlow 9380 → 发布清单 → 网关检索
```

---

## 2. 自进化链路（逐跳）

### 2.1 桌面端发什么

只有两个工具会产生候选（`candidateCollection` 开启时）：

| 触发 | event_type | 携带字段 |
|---|---|---|
| `web_browse` 读到论文页（有 DOI 或标题） | `source_read` | `identity{doi?,title}`、`locations[{url, provider:"deepseek_fetch"}]`、`usage{read:true, read_scope:"fulltext"}` |
| `academic_search` 检索结果 | `source_discovered` | `identity{doi?,title?,publication_year?}`，无 locations、无 usage |

- `event_id` 由 DOI/标题/URL 稳定哈希生成，重复读同一篇不会产生新事件。
- 发送是 **fire-and-forget**：失败静默，不阻塞用户。
- 不发送：聊天内容、附件、正文、本地路径。

真实载荷：

```json
{
  "event_id": "evt_read_6f0c...",
  "event_type": "source_read",
  "priority": "normal",
  "identity": {"doi": "10.1128/mbio.00642-25", "title": "Propionate serves as..."},
  "locations": [{"url": "https://...", "provider": "deepseek_fetch",
                 "location_type": "publisher_landing_page"}],
  "usage": {"read": true, "read_scope": "fulltext"}
}
```

### 2.2 网关做什么

- `POST /corpus/v1/candidates`（用户 JWT）→ 用**服务 token** 转发到 SelfCorpus，`Idempotency-Key` = `event_id`。
- 服务 token 不下发桌面端。
- 每 30 秒拉一次 `GET /corpus/v1/releases/active`，缓存清单，作为 Evolved 检索的 `document_ids` 白名单。

### 2.3 SelfCorpus 收什么

`POST /corpus/v1/candidates`，严格校验（`extra="forbid"`）：

| 校验 | 失败行为 |
|---|---|
| `Idempotency-Key == event_id` | 400 |
| 事件指纹（payload 哈希）与同 id 历史不一致 | 409 |
| 身份至少要有一个标识或标题 | 422 |
| location URL 必须是公开 HTTP(S)、无凭据、无 query | 422 |

处理：

| event_type | 结果 |
|---|---|
| `source_read` | `candidate=accepted` + `acquisition_job=pending`（真正会去取全文） |
| `source_discovered` | `candidate=discovered`，**不建任务**（搜到不等于读过） |

### 2.4 管道五步

```
resolve -> fetch -> licence -> normalize -> publish
```

1. **resolve**：并行查询 PMC OA / Europe PMC / OpenAlex / Unpaywall，得到候选位置并按「许可 -> 版本 -> 格式 -> 来源」排序。
2. **fetch**：按序尝试，失败换下一个来源；记录每次尝试（`acquisition_attempts`）。
3. **licence**：Tier A 读文件内的 CC 链接；Tier B 用位置元数据（记录 `location_metadata`）。
4. **normalize**：JATS/TEI 转成统一 Markdown + 质量分。
5. **publish**：上传 RAGFlow -> 解析 -> 检索回读 -> 写 `ingest_operations` -> 生成 release -> 网关清单生效。

---

## 3. 数据来源

| 来源 | 能力 | 需 key | 限速（本地） | 日额度 |
|---|---|---|---|---|
| **PMC OA S3** | 全文 JATS/PDF/图 | 否 | 2 req/s | 不限 |
| **Europe PMC** | 全文 JATS | 否 | 2 req/s | 不限 |
| **OpenAlex** | 元数据 + PDF/TEI | 免费 key | 5 req/s | **70 文件、1 美元/天** |
| **Unpaywall** | OA 位置 | 否（email） | 10 req/s | 不限 |
| Zenodo / HAL（OAI-PMH） | 仓储记录 | 否 | 1 req/s | 不限 |
| bioRxiv / DOAJ / OpenAIRE | 预印本/发现 | 否 | 1 req/s | 不限 |
| arXiv / AGRIS | — | — | — | 本网络 403，未启用 |

---

## 4. 格式与解析

| 输入格式 | 解析器 | 输出 | 现状 |
|---|---|---|---|
| JATS XML | `corpus/jats.py` | Markdown（标题/作者/摘要/分节/图表注/参考文献） | ✅ 主力 |
| TEI XML（OpenAlex Grobid） | `corpus/normalization/tei.py` | Markdown | ✅ 主力 |
| PDF | 尚无自动解析（pypdf 计划中） | — | ⛔ 仅历史 PLOS PDF 在库 |
| HTML | 尚无（trafilatura 计划中） | — | ⛔ 拒绝 |
| DOCX | 尚无 | — | ⛔ 拒绝 |

统一产物：`var/selfcorpus/normalized/<run_id>/{article.md, metadata.json, receipt.json}`。

---

## 5. 数据库（24 张表）

| 层 | 表 |
|---|---|
| 入口 | `events`、`works`、`identifiers`、`candidates` |
| 获取 | `acquisition_jobs`、`fulltext_locations`、`acquisition_attempts`、`artifacts` |
| 治理 | `license_evidence`、`core_registry`、`revocations` |
| 归一化 | `normalization_runs` |
| 入库 | `ingest_operations`、`ragflow_documents` |
| 发布 | `releases`、`release_documents`、`active_release`、`publication_audit`、`batches`、`batch_items` |
| 元数据 | `metadata_records` |
| 运维 | `provider_runs`、`provider_state` |

当前行数：events 23、works 53、artifacts 10、ingest_operations 20、release_documents 180、provider_runs 706、core_registry 1,899。

---

## 6. 什么被屏蔽，什么被放行

### 放行

| 条件 | 说明 |
|---|---|
| 许可 = **CC BY 4.0 / CC0**（文件内证据） | Tier A，最强 |
| 许可 = **cc-by / cc0**（OpenAlex、Unpaywall 位置声明） | Tier B，已开启，记录 `location_metadata` |
| 身份唯一匹配 | DOI / PMCID / PMID 一致 |
| 格式 属于 {JATS, TEI} | 目前仅这两种能解析 |
| 正文 >= 500 字符、非错误页 | 硬校验 |
| 质量分达标 | JATS/TEI 实测 90-100 分 |

### 屏蔽

| 条件 | 原因 | 结果 |
|---|---|---|
| 许可 `CC BY-NC*` / `CC BY-ND` | 不允许商用或演绎索引 | `licence_not_allowed` |
| 许可 `other-oa` 或空 | 证据不足 | `license_unverified` |
| 同一 DOI 已在 Evolved | 同库去重 | `already_evolved` |
| 已撤回（revocations） | 人工撤出 | `revoked` |
| 正文相似度 >= 0.60 于 Core | **只记录**，不阻止（Core 将被替换） | `core_overlap` |
| 无任何合法全文位置 | 付费墙 | `no_location` |
| 格式为 PDF/HTML/DOCX | 解析器未接 | `unsupported_format` |

> Core 重复曾经阻止入库，现已改为**只记录**：Evolved 的目标是逐步替换 Core。

---

## 7. 当前入库比例

### 50 篇基准集（真实）

| 结果 | 数量 | 占比 |
|---|---|---|
| **已入 Evolved（全文）** | **15** | **30%** |
| 元数据条目（无全文） | 6 | 12% |
| 已在 Core（无需重复） | 12 | 24% |
| 无合法全文或许可拒绝 | 17 | 34% |

有效覆盖：**21/50 = 42%**（全文 + 书目），另外 12 篇 Core 里本来就有。

### 系统规模

| 库 | 文档 | Chunk |
|---|---|---|
| `citrus-evolved` | 20 | 947 |
| `citrus-metadata` | 6 | 6 |
| `CitrusScholar`（Core） | 4,911 | 63,788 |

---

## 8. 第二入口：直接上传文献表

已实现，两条路径。

### 8.1 HTTP 批量接口（新增）

```
POST /corpus/v1/candidates/batch
Authorization: Bearer <SELFCORPUS_SERVICE_TOKEN>

{"items":[
  {"doi":"10.1371/journal.pone.0361406"},
  {"title":"论文标题"},
  {"doi":"10.1234/xyz","priority":"high"}
]}
```

- 每条生成确定性 `event_id`（`evt_batch_<sha1>`），**重复上传不会重复入库**；
- 返回每条的状态（accepted / discovered / 冲突）；
- 单次上限 500 条。

实测返回：

```json
{"submitted":2,"results":[
 {"doi":"10.7554/elife.91684","event_id":"evt_batch_d6d4c5b1a8ca7068d2a8",
  "status":"accepted","candidate_id":"cand_7b1d6af8e43348c4",
  "acquisition_job_id":"job_9688eaa142ac422e"}]}
```

### 8.2 CLI

```bash
cd ~/selfcorpus && . ./.env
.venv/bin/python tools/import_candidates.py 名单.txt --probe          # 空转体检
.venv/bin/python tools/import_candidates.py 名单.txt --probe --apply  # 提交
```

上传后由 04:10 的 `cycle-v2` 自动消化，也可立刻手动跑：

```bash
.venv/bin/python -m corpus --data-dir var/selfcorpus cycle-v2 --limit 20
```

---

## 9. 目录树

```
selfcorpus/
├── corpus/
│   ├── api.py                  # HTTP API：候选、批量、状态、清单（8084）
│   ├── config.py               # 环境配置（预算/并发/Tier B）
│   ├── contracts.py            # 事件契约（严格校验）
│   ├── candidates.py           # 去重、指纹、入队
│   ├── acquisition.py          # legacy 获取路径
│   ├── v2.py                   # 新管道：resolve -> fetch -> licence -> normalize
│   ├── v2_publish.py           # 提升到 ingest_operations + 发布
│   ├── metadata_only.py        # 书目卡片
│   ├── licensing/evidence.py   # Tier A/B 许可判定
│   ├── free/{registry,budget}.py   # 来源注册表、令牌桶/预算/熔断
│   ├── sources/{pmc_oa,europe_pmc,openalex,unpaywall,oai_pmh}.py
│   ├── resolvers/{fulltext,ranking}.py
│   ├── normalization/{tei,quality,build}.py
│   ├── jats.py  ingestion.py  publication.py  ragflow.py  batch.py
│   ├── registry.py  maintenance.py  cleanup.py  db.py
│   └── __main__.py             # CLI：v2 / cycle-v2 / oai / metadata / publish
├── tools/{import_candidates,rebuild_core_registry,coverage_report}.py
├── tests/                      # 66 个测试
├── docs/                       # 架构、许可、质量、上线、本报告
├── deploy/                     # systemd + 网关适配补丁 + 打包
└── var/selfcorpus/             # sqlite、temp、normalized、metadata、backups
```

---

## 10. 运维

| 单元 | 作用 | 频率 |
|---|---|---|
| `selfcorpus-api` | 8084 API | 常驻 |
| `selfcorpus-cycle` | legacy 批次 | 03:00 |
| `selfcorpus-cycle-v2` | 新管道批次 | 04:10 |
| `citrusscholar-corpus-copy` | 网关 8093 | 常驻 |
| `citrusscholar-embed` | bge-m3 | 常驻 |

---

## 11. 已知限制

1. **PDF/HTML 暂不能入库**，只有 JATS/TEI。
2. **许可仍是最大漏斗**：50 篇里 17 篇因许可或全文缺失被拒。
3. **Core 重复只记录不阻止**，检索会看到两条（替换期的预期状态）。
4. **EPMC 单次约 15 秒**，批量已并行到 4 路。
5. **OpenAlex 免费额度 70 文件/天**，超出只暂停该来源。
6. **元数据条目不能全文检索**，只提供书目卡片。
