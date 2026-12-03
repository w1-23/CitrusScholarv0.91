# 实用化整改报告

日期：2026-12-02 ｜ 依据：最终实用化整改指令（三件最重要的事：恢复 PDF/HTML、统一文献身份、减少非必要拦截）

---

## 1. 修改的文件

| 文件 | 改动 |
|---|---|
| `corpus/normalization/pdf.py` | **新增**：pypdf 轻量预检（页数、首页文本、门禁页识别），PDF 不再转 Markdown，交给 RAGFlow 原生解析 |
| `corpus/normalization/html.py` | **新增**：Trafilatura 正文提取 → Markdown，排除登录页/错误页/验证码页 |
| `corpus/normalization/build.py` | 重写为 `prepare()`：返回 `markdown` 或 `raw`（PDF 直传），格式分发到 JATS/TEI/PDF/HTML |
| `corpus/sources/generic.py` | **新增**：位置型来源（Unpaywall、OAI-PMH）的通用下载器 |
| `corpus/sources/biorxiv.py` | **新增**：bioRxiv/medRxiv 预印本（JATS/PDF） |
| `corpus/sources/zenodo.py` | **新增**：Zenodo 记录 → PDF 文件 |
| `corpus/v2.py` | 归一化支持 raw 直传；非 XML 内容走 Tier B 许可；质量失败不再崩溃，返回 `quality_failed` |
| `corpus/v2_publish.py` | 上传按真实扩展名与 MIME（`.pdf` → `application/pdf`）；保留 Core 重叠记录 |
| `corpus/resolvers/fulltext.py` | 接入 biorxiv / zenodo 两个新来源 |
| `corpus/metadata_only.py` | **停止写入 RAG 数据集**，只维护 SQLite 身份 |
| `corpus/db.py` | `metadata_records` 增加 `dataset_id`；`doi` 改为可空唯一；旧表自动重建迁移 |
| `corpus/__main__.py` | `cycle-v2` 增加重试/隔离落库、并发参数；Pipeline 传入 budget/http |
| `tools/identity_backfill.py` | **新增**：Evolved / Core 两遍身份补全 |

已停用：`selfcorpus-cycle.timer`（legacy 03:03），只保留 `cycle-v2`（04:10）。
已删除：`citrus-metadata` 数据集（6 条卡片已迁入 SQLite 身份表，删除返回 200）。
网关：移除 `RAGFLOW_METADATA_DATASET`，不再查询书目数据集；8093 健康检查 200。

---

## 2. 真正可用的来源

| 来源 | 状态 | 实测证据 |
|---|---|---|
| PMC OA S3 | ✅ 全文 | JATS + PDF，md5 校验 |
| Europe PMC | ✅ 全文 | JATS（平均 14.9 秒/次） |
| OpenAlex | ✅ 全文 | TEI 与 PDF（免费额度 70 文件/天） |
| Unpaywall | ✅ 位置 | HTML 落地页可用，但出版商页面常需 JS，正文提取可能不足 |
| **bioRxiv / medRxiv** | ✅ **已实测** | `10.64898/2026.11.24.768451` → XML，许可 `cc by nc`（按策略拒绝） |
| **Zenodo** | ✅ **已实测** | `10.5281/zenodo.24743552` → PDF，`cc-by-4.0`，**成功入库 32 chunk** |
| HAL | ⚠️ 仅 Identify | OAI-PMH 客户端已通，尚未接入 Resolver |
| OpenAIRE | ⚠️ 未接入 Resolver | 接口间歇超时 |
| DOAJ | ⚠️ 仅元数据 | 不产生全文 |
| arXiv / AGRIS | ❌ 403 | 本网络不可用，适配器保留 |

---

## 3. 可以实际入库的格式

| 格式 | 路径 | 状态 |
|---|---|---|
| JATS XML | 自研转换 → Markdown | ✅ 主力 |
| TEI XML（OpenAlex Grobid） | 自研转换 → Markdown | ✅ 主力 |
| **PDF** | pypdf 预检 → **RAGFlow 原生解析** | ✅ **已恢复**（实测 41 chunk / 7 chunk / 32 chunk 三例） |
| **HTML** | Trafilatura → Markdown | ✅ 代码可用；出版商 JS 页面会因正文过短被拒 |
| DOCX | — | 不做 |

PDF 不再转 Markdown，RAGFlow 负责切分与编码。

---

## 4. 历史文献身份补全

| 项 | 数量 |
|---|---|
| `works` 总数 | **4,961** |
| `metadata_records` | **4,932** |
| 已映射 RAGFlow 文档 | **4,932** |
| 其中有 DOI | **1,771** |
| 来源分布 | core 4,906 · evolved 20 · openalex 6 |

- Evolved：第一遍 +21 条身份。
- Core：扫描 4,844 篇（其余已在前次部分运行中映射），新增 4,838 条。
- 无 DOI 的历史文档**全部保留**，分配稳定 `work_id`，标记 `status=core`，不删除不下架。
- DOI 只是标识，不是入库条件：没有 DOI 的文档同样有身份。

---

## 5. 仍然无法获取全文的原因

| 原因 | 典型情况 | 处理 |
|---|---|---|
| 付费墙 | ACS、APS、部分 Elsevier/Wiley | `no_location`，保留身份，等待换来源 |
| 许可不在白名单 | CC BY-NC / ND | `licence_not_allowed`，隔离 |
| 出版商 HTML 需 JS | Taylor & Francis 落地页 | `quality_failed`，可后续换 PDF |
| 网络 403/429/超时 | arXiv、部分仓储 | `retry_wait`，按指数退避重试（30 分钟起，最长 24 小时） |
| OpenAlex 免费额度用尽 | 超过 70 文件/天 | 只暂停 OpenAlex，其余来源继续 |

50 篇基准集当前：**全文入库 17 篇**（比整改前 +2，新增 PDF 两篇）、书目身份 6 篇、Core 已有 12 篇、无合法全文 15 篇。

---

## 6. 当前队列、定时与发布状态

| 项 | 状态 |
|---|---|
| 活跃发布 | `rel_30be450f0aaf…`，**22 篇** |
| `citrus-evolved` | 22 文档 / **986 chunk** |
| `CitrusScholar` | 4,911 文档 / 63,788 chunk（未改动） |
| 候选 | accepted 25 · discovered 8 |
| 任务 | fulltext_acquired 23 · quarantined 1 · core_duplicate 1 |
| 定时 | `cycle-v2` 04:10（legacy 已停用） |
| 服务 | 8084 / 8093 / 9380 全部 healthy，测试 66 项通过 |

---

## 附：与原报告的差异

- `citrus-metadata` 不再是知识库，元数据回到 SQLite 身份体系。
- Tier B 是正式策略：位置元数据（OpenAlex/Unpaywall/PMC JSON）可作为许可证据，记录 `license_metadata` 来源。
- Core 重叠、正文相似度只记录，不拦截。
- 质量评分只保留硬校验（文件有效、身份一致、正文可用、解析成功、检索回读）。
