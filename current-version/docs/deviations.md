# 与往期规范的差异（2026-11-29 决策后）

往期（11-29 上午）为绕开环境限制做过三处临时方案，本次决策**全部撤销**：

| 往期临时方案 | 现状 | 原因 |
|--------------|------|------|
| 本地 BM25 + E5 混合检索 | **已移除**：代码归档到 `.runtime/archive/local-retrieval/`，不参与运行 | 决策 #1：只用 RAGFlow，不做 fallback |
| DashScope 作为模型上游 | **已停用**：`.runtime/env` 中保留注释供回滚，网关只读 `OPENCODE_API_KEY` | 决策 #2：模型供应商为 OpenCode Go |
| 自研 HTML 抓取作为联网兜底 | **已移除**：只调用 DeepSeek `/v1/tools/fetch` | 决策 #3：DeepSeek 官方 API |

仍然存在的环境限制（不是设计选择）：

1. **Docker 权限**：`wangziqiang` 不在 `docker` 组，`docker.sock` 拒绝访问 → RAGFlow 无法启动。已备好 `deploy/ragflow/*`，
   权限开放后一条命令部署。**当前不声称 RAGFlow 已部署。**
2. **OPENCODE_API_KEY / DEEPSEEK_API_KEY 缺失** → 模型与联网接口按设计返回 503，不做模拟。
3. **macOS/Windows 安装包**：需要在对应 Runner 构建，当前仓库未接 GitHub Actions（网络与仓库权限待提供）。
4. **本地隔离**：仍是策略级（Pi `tool_call` 拦截 + 工作区限定），不是内核级沙箱；`sandbox-v20261118.sif` 仅评估，未启用。
