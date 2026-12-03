# 归一化合同

目标：任何合法获取的原始文件，都产出同一形状的 `NormalizedDocument`，再交给 RAGFlow。

## 数据结构

```python
@dataclass
class NormalizedDocument:
    work_id: str
    version_id: str
    markdown: bytes          # 正文，含图注/表格/公式的文本表达
    assets: list[Asset]      # 独立保存，不保证进 RAGFlow
    metadata: dict           # title/authors/doi/journal/year/license
    references: list[dict]
    receipt: Receipt

@dataclass
class Receipt:
    parser: str
    parser_version: str
    raw_sha: str
    output_sha: str
    metrics: dict            # 字符数/章节/参考文献/图/表/公式/噪声
    warnings: list[str]
    quality_score: int
    structure: str           # strong | weak
```

落盘：

```
var/selfcorpus/normalized/<op_id>/
├── article.md
├── assets/
├── metadata.json
├── references.json
└── receipt.json
```

## 解析器

| 格式 | 首选 | 依赖 | 许可 |
|---|---|---|---|
| JATS XML | `normalization/jats.py` | 标准库 | — |
| TEI XML | `normalization/tei.py` | lxml | BSD |
| HTML | `trafilatura` | Apache-2.0 | ✅ |
| 文本 PDF | `pypdf` | BSD | ✅ |
| PDF 表格（可选） | `pdfplumber` | MIT | ✅ |
| DOCX | `python-docx` | MIT | ✅ |

不引入 PyMuPDF（AGPL）、GROBID（不可部署）、Docling（6 GB，非必需）。

## Markdown 规则

1. 标题：`#` 文献标题，`##` 一级章节，`###` 二级章节。
2. 表格：尽量转成 Markdown 表；无法转换时保留表号与表注文本。
3. 公式：保留公式编号与可读表达（LaTeX 或行内文本）；不得静默丢弃。
4. 图注：保留 `**Fig. N**` + 图注文本；图片文件进 `assets/`。
5. 参考文献：编号列表，保留 DOI/URL。
6. 噪声：页眉页脚、重复行、乱码写入 `receipt.warnings`。

## RAGFlow 资产合同（实施前必须实测）

隔离 Dataset 三组对照：

| 组 | 上传 | 观察 |
|---|---|---|
| A | 仅 `article.md`（含 `![Fig 1](assets/f1.png)`） | 图片引用是否保留 |
| B | `article.md` + `f1.png` 同批 | 是否成为独立文档 |
| C | 分开上传 | 文档数与检索差异 |

**默认合同（实验前）**：

- 正文检索以 Markdown 文本为准，图注/表格/公式必须转成文本表达；
- assets 独立保存并关联 `work/version/artifact`，**不假定 RAGFlow 管理图片**；
- 若实测不支持内联图片，Markdown 中只保留图注与“图 N”占位，不写相对路径。

## 失败处理

| 情况 | 处理 |
|---|---|
| 格式识别失败 | `unsupported_format`，进人工 |
| 解析器异常 | 换备用解析器一次，仍失败 `conversion_failed` |
| 质量不达标 | `quality_failed`，可换格式重试一次 |
| 产物哈希与回执不一致 | 拒绝入库，记 `receipt_mismatch` |

## 幂等

- `normalization_runs` 每次转换新增一行，不覆盖历史。
- 同一 artifact 的相同 parser+version 已成功时，复用其 `run_id`。

## 实测结论（2026-12-02，RAGFlow v0.20.5）

在隔离数据集 `citrus-asset-a` / `citrus-asset-b` 上做了两组对照：

| 组 | 上传 | 结果 |
|---|---|---|
| A | 仅 `article.md`（含 `![Figure 1](fig1.png)`） | 1 个文档 / 1 chunk；图注文本保留，`fig1.png` 作为普通文本保留，无图片字段 |
| B | `article.md` + `fig1.png` 同一批次 | **2 个独立文档**（md 与 png 互不关联）；md 的 chunk 仍只含文本引用 |

结论：

1. RAGFlow **不会**把 Markdown 里的相对图片路径解析成同一文档的图片资源。
2. 同批上传的图片会变成独立文档，进入检索池，污染结果。
3. 图注文本本身能保留并可检索。

因此合同定为：

- Markdown 中**保留图注文本**（`**Figure 1** ...`），**不写**图片相对路径；
- 图片与补充材料存在 `assets/`，按 work/version 关联，**不上传**到语料库数据集；
- 表格转 Markdown 表；公式保留编号与可读表达。

