# 验收记录（正式架构）

## 运行

```bash
cd ~/piScholar/CitrusScholar-v3
. .venv/bin/activate && export PYTHONPATH=server
python tools/acceptance.py          # 三态：pass / fail / blocked
```

## 最近一次（2026-11-29 12:45）

- **20 pass / 0 fail / 5 blocked** → `.runtime/acceptance/20261129T132354.md`
- 新增通过：OpenCode Go 真实探测、模型对话（含 `x-opencode-session`）、流式、工具调用、DeepSeek 搜索/抓取、
  桌面 Pi 内核（OpenCode Go）
- 阻塞项（全部因 RAGFlow 未部署）：数据集、中文/英文检索、引用回查、知识库端到端
- 资料库：完全本地（`CitrusScholarData/library`），不随检索上传；共享知识库只由管理员通过 RAGFlow 维护

## 四场景真实验收（新增）

| 场景 | 结果 | 产物 | 工具 |
|---|---|---|---|
| 数据审查 | PASS | `audit_report.md`、`audit_rules.py`、`audit_findings.json` | bash/read/write/edit |
| 科研绘图 | PASS | `figure.svg`、`figure.png`、`figure.pdf` | bash/write/read/edit |
| 文献核验 | PASS | `reference_report.md` | academic_search + bash |
| 科研诚信 | PASS | `integrity_report.md` | knowledge_search(503 如实) + academic + deepseek_search |

记录：`.runtime/acceptance/scenario-*.json`

## 关键证据

| 项 | 结果 |
|---|---|
| 模型探测 | `content="OK"`，`deepseek-v4.1-flash`，`opencode.billing_source=go` |
| 会话头 | 带 `x-citrus-session` 请求成功返回「会话正常」 |
| 流式 | 21 个 SSE 帧 |
| 工具调用 | 1 个 tool_call |
| DeepSeek 搜索 | Wiley 论文（CsRIN4 编辑） |
| DeepSeek 抓取 | 916 字符本地化 Markdown |
| 桌面内核 | `ANSWER: 1+1=2` |

## 解除 RAGFlow 阻塞后

```bash
bash deploy/ragflow/up.sh && bash deploy/ragflow/check.sh
# 写入 RAGFLOW_API_KEY 后：
python tools/ragflow_ingest.py --dataset CitrusScholar --workers 4
python tools/ragflow_verify.py
python tools/acceptance.py            # 期望 blocked 归零
```
