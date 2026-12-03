# 源码分包说明

本仓库根目录下新增了三个独立子目录，分别是三条链路的源码/配置快照：

| 子目录 | 内容 | 说明 |
|---|---|---|
| [`selfcorpus/`](selfcorpus/README.md) | **自进化库**源码 | 候选队列、免费全文获取、许可闸门、归一化、RAGFlow 发布、文献身份注册表 |
| [`ragflow/`](ragflow/README.md) | **RAGFlow 部署配置** | 实际在跑的 v0.20.5 编排与环境模板（非上游源码） |
| [`current-version/`](current-version/README.md) | **当前运行的版本** | PiScholar v3 corpus 网关副本（:8093）的服务端与桌面端源码 |

## 三条链路的关系

```
桌面端 / 客户端
      │
      ▼
current-version/   网关（:8093）── 服务令牌 ──▶ selfcorpus/  自进化库（:8084）
      │                                              │
      └──────────── RAGFlow（ragflow/ 部署，:9380）◀──┘
```

## 安全说明

这三个目录**不含任何真实密钥**：所有 `.env` 都换成了字段清空的 `.env.example`，
运行期覆盖文件换成 `.runtime/overrides.example`，服务令牌、数据库密码、RAGFlow API Key
一律留空，由部署方自行注入。
