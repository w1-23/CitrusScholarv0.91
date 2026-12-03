# SelfCorpus 2.0 架构

状态：影子模式已实现（S0–S1）；生产入口仍为 legacy。

## 六层

```
候选 → 身份 → Free Source Registry → Location Resolver
   → Free Budget Manager → Acquisition Attempts
   → [闸门 A 可获取性] → 下载 → Artifact
   → [闸门 B 索引许可] → License Evidence
   → Normalization（JATS/TEI/PDF/HTML/DOCX）
   → Quality（硬校验 + 软评分 + 人工）
   → RAGFlow Publisher（受背压控制）→ Retrieval Verify → Release
```

三条原则：

1. 来源只负责“找到并拿到文件”，不做最终解析。
2. 转换在许可校验之后、上传之前；转换不改变授权状态。
3. 所有格式共用同一个 Publisher 与入库状态机。

## 代码模块

| 模块 | 职责 |
|---|---|
| `corpus/config.py` | 环境配置：来源开关、预算上限、超时、并发 |
| `corpus/free/registry.py` | 来源能力、官方/本地限速、条款 URL、启用状态 |
| `corpus/free/budget.py` | 令牌桶、日额度、UTC 重置、熔断、调用记账 |
| `corpus/resolvers/fulltext.py` | 并行查询、去重、排序、错误隔离 |
| `corpus/resolvers/ranking.py` | 许可 → 版本 → 格式 → 来源 排序 |
| `corpus/sources/*.py` | 各来源 Adapter（pmc_oa / europe_pmc / openalex / unpaywall） |
| `corpus/normalization/*` | 格式识别与转换（待 S3–S4） |
| `corpus/ingestion/*` | 唯一上传与检索验证入口（待 S5） |

## 数据模型

新增 11 张表（只增不删）：

```
works → versions → fulltext_locations → acquisition_attempts → artifacts
      → license_evidence → normalization_runs → ingest_operations
      → ragflow_documents
provider_runs（调用与费用）、provider_state（配额与熔断）
```

- `normalization_runs` 不引用 `ingest_operations`，避免循环依赖。
- `ingest_operations` 新增可空列 `normalization_id`。
- 一个 artifact 可有多条 normalization run，历史不覆盖。

## 预算与限速

- 每来源独立令牌桶（`provider_state.last_request_at`）。
- 日额度按 **UTC** 日期重置（`provider_state.day_utc`）。
- OpenAlex：70 文件/天 + $1/天，双上限；每次下载前查 `/rate-limit`；**禁止使用 prepaid 余额**。
- 连续 5 次失败熔断 10 分钟，其他来源不受影响。
- 免费额度耗尽只暂停该来源。

## 背压

```
download_queue_depth      → 暂停新下载
normalization_queue_depth → 先消化再下载
ragflow_parse_queue_depth → 暂停 Publisher（不回滚已下载）
disk_usage > 80%          → 停止下载
memory_usage > 85%        → 降并发
```

50 篇/天是运维目标，不是硬停止；达到后继续消化队列。

## 与既有系统边界

- 候选、身份、Core 去重、许可硬门槛、批次、发布、回滚：不变。
- RAGFlow：唯一正式索引，不改其内部数据库。
- `SELFCORPUS_RESOLVER=legacy`（默认）保留现有 PLOS/EPMC 路径。

## Core 重叠策略（2026-12-02 决策）

Evolved 的目标是逐步替换 Core，因此：

| 闸门 | 行为 |
|---|---|
| DOI 在 `core_registry` | **不再阻止**，仅记录 `core_overlap` |
| 正文与 Core 高度相似（≥0.60） | **不再阻止**，记入 `core_overlap` 数值 |
| 已在 Evolved（phase=verified） | 仍然阻止 |
| 撤回（revocations） | 仍然阻止 |

`Publication(allow_core_overlap=True)` 让发布与清单都不再排除 Core 重复项；该开关默认关闭，legacy 路径行为不变。

后果：同一篇论文可能同时出现在 Core 与 Evolved 的检索结果里（实测 PthA4 两条，0.680/0.669）。这是替换期的预期状态。

## 元数据条目（metadata_only）

没有全文的文献（付费墙、无 OA）进入 `metadata_records`，生成书目卡片：

- 标题、作者、期刊、年份、DOI、摘要；
- 存入独立数据集 `citrus-metadata`，不进入全文检索池；
- 卡片末尾标注“Metadata-only record: full text is not held in this library”。

元数据是事实信息，不涉及全文版权，因此不经过许可闸门。

## 元数据条目接入检索（2026-12-02）

网关 8093 的 `KnowledgeEngine` 新增 `_metadata_hits`：

- 查询 `citrus-metadata` 数据集（环境变量 `RAGFLOW_METADATA_DATASET`）；
- 结果 `source_type="metadata"`，从卡片首行取标题、从 `doi:` 行取 DOI；
- 合并进检索结果，`limit/2` 条，`similarity_threshold` 默认 0.25。

实测：查询 "CsNF-YA5 overexpression drought tolerance" → metadata 命中 0.825 排第一；常规查询仍以 core/evolved 为主。
