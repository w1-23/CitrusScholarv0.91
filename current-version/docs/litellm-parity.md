# LiteLLM 转发兼容性验证（2026-11-29 13:45）

目标：确认 LiteLLM 作为前置网关时，`x-opencode-session` 能透传到 OpenCode Go，模型与用量正常。

## 环境

- LiteLLM `litellm[proxy]` 安装在 `.runtime/litellm-venv`（Python 包方式，未用 Docker）
- 配置：`deploy/litellm/config.yaml`，`general_settings.forward_client_headers_to_llm_api: true`
- 模型映射：`opencode_go/deepseek-v4.1-flash` → `https://opencode.ai/inference/go/openai/v1`

## 结果

| 路径 | 请求头 | 结果 |
|---|---|---|
| 直连 LiteLLM `:4000` | `x-opencode-session: citrus-litellm-001` | `content="OK"`，model `deepseek-v4.1-flash`，usage 45 |
| 本网关(litellm 模式 `:8084`) → LiteLLM → OpenCode Go | `x-citrus-session: citrus-gw-litellm-01` | HTTP 200，`content="OK"`，model 正确 |

OpenCode Go 对缺失会话头的请求会返回 400 MissingSessionID；两次均 200，证明会话头已到达上游。

## 切换方式

```bash
deploy/litellm/run.sh     # 需 OPENCODE_API_KEY
CITRUS_V3_UPSTREAM_MODE=litellm
CITRUS_V3_LITELLM_BASE=http://127.0.0.1:4000/v1
CITRUS_V3_LITELLM_KEY=<LITELLM_MASTER_KEY>
```

默认仍直连 OpenCode Go（少一跳、少一个依赖）。
