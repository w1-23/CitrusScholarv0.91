# API 契约

Base: `http://127.0.0.1:8083`（经 SSH 转发）。除 `/health`、`/version`、`/account/v1/login|register` 外均需
`Authorization: Bearer <JWT>`。错误统一为：

```json
{"error": {"code": "knowledge_empty", "message": "可读文案", "detail": {}}}
```

## 账号 `/account/v1`

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/register` | `{username,password,invite}`；邀请码开启时必须有效 |
| POST | `/login` | `{username,password}` → `{token,expires_at,user}` |
| GET | `/me` | 用户 + 当日额度 |
| POST | `/password` | `{current,new}` |
| GET | `/usage` | `{day,used_tokens,daily_limit,remaining_tokens}` |
| POST | `/invites` | 管理员生成邀请码 |
| GET | `/invites` | 管理员查看邀请码 |
| GET | `/admin/users` | 管理员用户列表 |
| POST | `/admin/users/{id}/status` | `{status: active\|disabled}` |

## 模型 `/model/v1`

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/catalog` | `{default_tier, models:[{model_id,display_name,context_window,max_output_tokens,capabilities,enabled}], quota}` |
| POST | `/chat/completions` | OpenAI 兼容；`model` 为档位 id；支持 `stream`、`tools`；响应带 `citrus.tier/request_id` |
| GET | `/usage` | 与 `/account/v1/usage` 相同 |

计费：流式在 `[DONE]` 后按最后一次 `usage` 记账；上游失败不计费。

## 知识 `/knowledge/v1`

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/search` | `{query,limit,filters}` → `{request_id,corpus_version,results[]}` |
| GET | `/sources/{source_id}` | 授权原文 Markdown + 片段清单 |
| GET | `/sources/{source_id}/chunks/{chunk_id}` | `{text,context,char_start,char_end,highlight_start,highlight_end}` |
| GET | `/health` | RAGFlow 状态、数据集文档/分块数、映射表统计、dataset_error |

`results[]` 字段：

```json
{
  "citation_id": "cite_…", "source_id": "doc_…", "source_version": "v1", "chunk_id": "chk_…",
  "title": "CitPH4 Confers Resistance…", "authors": [], "year": 2020, "doi": "10.…",
  "section": "Results", "text": "…", "score": 0.98,
  "char_start": 12034, "char_end": 13100, "located": true, "source_type": "knowledge"
}
```

> `citation_id/source_id/chunk_id` 仅供客户端内部解析；桌面端不会把这些值传给模型，也不在界面展示。

## 网络与学术 `/web/v1`

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/deepseek/search` | `{query,ori_question,limit}` → DeepSeek `/v1/tools/search`；无 Key 503 |
| POST | `/deepseek/fetch` | `{url,max_chars}` → DeepSeek `/v1/tools/fetch`（title/content）；非 http(s) 400 |
| GET | `/academic/search?q=&provider=openalex,crossref&limit=` | 多源合并去重 |
| GET | `/academic/{provider}?q=&limit=` | 单源 |
| GET | `/academic/doi/{doi}` | Crossref 精确 DOI 元数据 |

## 发布 `/release/v1`

`GET /latest?platform=linux&channel=stable` →

```json
{"available": true, "version": "3.0.1", "platform": "linux", "url": "…", "sha256": "…", "notes": "…", "published_at": 1795…}
```

## 健康

| 路径 | 认证 | 返回 |
|------|------|------|
| `/health` | 否 | `{status,service,version,invite_required,knowledge_engine}` |
| `/version` | 否 | API 分组列表 |

每个响应都带 `X-Request-Id` 与 `X-Elapsed-Ms`。
