# 免费来源矩阵

只记录**本轮实测**结果；未实测的能力明确标注为“未验证”，不得当作可用。

## 实测状态（2026-12-02）

| 来源 | 能力 | 实测 | 官方限制 | 本地安全限速 | 日额度 |
|---|---|---|---|---|---|
| **PMC OA S3** | 全文（JATS/PDF/图） | ✅ 200，`PMCxxxxxxx.y/{xml,pdf,txt,json,jpg}` | 仅官方渠道：Cloud Service / OAI-PMH / E-Utilities / BioC | 2 req/s | 本地不设 |
| **Europe PMC** | 全文 JATS | ✅ 200（平均 14.9 秒/次，偶发超时） | 未公布统一 rps | 2 req/s | 本地不设 |
| **OpenAlex** | 元数据 + PDF/TEI | ✅ 200（key） | 30 req/s；文件 100 credits / $0.01 | 5 req/s | **70 文件、$1/天** |
| **Unpaywall** | OA 位置 | ✅ 200 | 10 req/s | 10 req/s | 本地不设 |
| bioRxiv / medRxiv | 预印本全文 | ✅ API 200（未接入解析） | 未公布 | 1 req/s | 本地不设 |
| Zenodo | 记录/文件 | ✅ API 200（未接入解析） | 访客 60/min，搜索 30/min | 0.5 req/s | 本地不设 |
| HAL | 仓储全文 | ✅ API 200（未接入解析） | 未公布 | 1 req/s | 本地不设 |
| OpenAIRE | 位置 | ⚠️ 间歇超时 | 匿名 60/h | 1 req/s + 熔断 | 本地不设 |
| DOAJ | 期刊发现 | ✅ API 200 | 未公布 | 1 req/s | — |
| OAI-PMH | 仓储位置 | 未实现 | 依仓储 | 1 req/s | 本地不设 |
| arXiv | 全文 | ❌ 403（本网络） | ~1 req/3s | 0.33 req/s | 未启用 |
| AGRIS | 农业文献 | ❌ 403 | 无公开机器接口 | 0.5 req/s | 未启用 |

> `daily_quota=None` 表示“本地未设上限”，**不代表可以无限请求**；仍须遵守对方条款、429 与熔断。

## 来源分工

| 角色 | 来源 |
|---|---|
| 全文文件 | PMC OA S3（首选）、Europe PMC、OpenAlex Fulltext |
| 位置发现 | Unpaywall、OpenAIRE |
| 预印本 | bioRxiv / medRxiv |
| 仓储 | Zenodo、HAL、OAI-PMH |
| 仅元数据/发现 | DOAJ、Crossref（现有） |

## 去重与优选

- 同一 work 只保留一个选定位置；URL 归一化后去重（忽略 query）。
- 排序：许可证据强度 → 版本（published > accepted > preprint）→ 格式（JATS/TEI > PDF > HTML）→ 来源（PMC > EPMC > OpenAlex > Unpaywall）。
- OpenAlex 的 `cc-by` 只是线索，**不加分、不当证据**。

## 未验证假设

1. PMC S3 Inventory 清单的路径与更新时延（当前用 list-objects 定位版本）。
2. PMC JSON `license_code` 的全部取值。
3. Zenodo / HAL 的 record 类型字段取值。
4. bioRxiv `published` 字段的覆盖率。
5. OpenAIRE 在本网络的稳定性。
6. RAGFlow 多文件上传是否保留图片（见 normalization-contract）。

## OAI-PMH 实测（2026-12-02）

| 仓储 | Identify | ListRecords | DOI 提取 |
|---|---|---|---|
| **Zenodo** `https://zenodo.org/oai2d` | ✅ protocol 2.0，earliest 2014 | ✅ `oai_dc` + resumptionToken | ✅ `https://doi.org/10.5281/...` → `10.5281/zenodo.N` |
| **HAL** `https://api.archives-ouvertes.fr/oai/hal/` | ✅ | 未测 | — |
| arXiv | 301（本网络不可用） | — | — |

用法：

```bash
corpus oai --base https://zenodo.org/oai2d --identify
corpus oai --base https://zenodo.org/oai2d --from-date 2026-12-01 --limit 20
```

## OpenAlex 下载重试

并发批量时会出现 429；`OpenAlex.fetch` 现在对 429/5xx 做 3 次指数退避（尊重 `Retry-After`），实测把 `10.1007/s42729-025-02637-z` 从失败变为成功入库。
