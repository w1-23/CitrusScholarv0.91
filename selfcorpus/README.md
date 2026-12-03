# SelfCorpus

独立于 PiScholar 的文献自进化服务：接收候选事件 → 用免费来源取全文 → 双许可闸门 → 归一化 → 写入 RAGFlow → 发布清单。

## 服务组成

| 端口 | 作用 |
|---|---|
| 8084 | SelfCorpus API（候选、批量、状态、发布清单），仅回环 |
| 8093 | PiScholar 副本网关，转发候选并做白名单检索（生产入口） |
| 9380 | RAGFlow（唯一正式索引，不改内部数据库） |

## 快速开始

```sh
uv sync --locked
uv run pytest -q                      # 66 项测试
. ./.env && . ./.env.ragflow          # 服务 token、RAGFlow、OpenAlex key

# 单篇：解析 → 取全文 → 许可 → 归一化 → 入库
uv run python -m corpus --data-dir var/selfcorpus v2 --doi 10.1371/journal.pone.0361406 --promote

# 批量：读名单（txt/csv/jsonl，每行一个 DOI）
uv run python tools/submit_list.py list.txt

# 夜间队列：候选 → 入库 → 发布
uv run python -m corpus --data-dir var/selfcorpus cycle-v2 --limit 20
```

## 入口

1. **桌面端自动**：`web_browse` 读到论文 → `source_read`；`academic_search` → `source_discovered`（只记录）。
2. **批量名单**：`POST /corpus/v1/candidates/batch` 或 `tools/submit_list.py`。
3. **夜间批次**：`selfcorpus-cycle-v2.timer`（04:10）处理所有 `accepted` 候选。

## 数据来源（全部免费）

PMC OA S3（JATS/PDF）、Europe PMC（JATS）、OpenAlex（TEI/PDF，免费额度 70 文件/天）、Unpaywall（位置）、Zenodo/HAL（OAI-PMH）。

## 文档

- [全局技术报告](docs/technical-report.md)
- [架构图](docs/selfcorpus-architecture.html)
- [六层架构与去重策略](docs/architecture-v2.md)
- [许可双闸门](docs/license-policy.md)
- [免费来源矩阵](docs/free-source-matrix.md)
- [归一化合同](docs/normalization-contract.md)
- [质量策略](docs/quality-policy.md)
- [上线与回滚](docs/rollout-plan.md)
- [PiScholar 转接契约](docs/integration-contract.md)
