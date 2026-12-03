# RAGFlow 部署配置（本项目的实际运行版本）

这里放的是我们实际在跑的 RAGFlow v0.20.5 部署配置，**不是 RAGFlow 上游源码**。上游源码请见 <https://github.com/infiniflow/ragflow>。

## 与上游默认配置的差异

| 项 | 值 | 原因 |
|---|---|---|
| `RAGFLOW_IMAGE` | `infiniflow/ragflow:v0.20.5-slim` | 解析走 CPU（实测 GPU 解析慢 5 倍），slim 镜像最小 |
| 端口映射 | 只保留 `${SVR_HTTP_PORT}:9380` | 宿主机 80/443 被 nginx 占用，原来的 `80:80` 会让容器起不来 |
| `DOC_BULK_SIZE` | `2`（默认 4） | 降低单批解析的 CPU 峰值 |
| `EMBEDDING_BATCH_SIZE` | `8`（默认 16） | 同上，减小 GPU 突发 |
| 嵌入模型 | `bge-m3@OpenAI-API-Compatible` → `http://172.18.0.1:9301/v1` | 由宿主机 GPU 上的独立嵌入服务提供 |

## 端口说明

```
9380  RAGFlow API / UI（仅回环）
9301  宿主机 bge-m3 嵌入服务（仅回环 + docker 网桥）
```

RAGFlow 容器通过 docker 网桥访问嵌入服务，宿主机侧需要一个只绑定网桥地址的转发（见
`selfcorpus/tools/embed_bridge.py` 与 `citrusscholar-embed-bridge.service`）。

## 部署

```sh
cp .env.example .env      # 填入密码、密钥
docker compose up -d
```

## 目录说明

| 文件 | 说明 |
|---|---|
| `docker-compose.yml` | 实际使用的编排（已按上表改过） |
| `docker-compose-base.yml` / `*-gpu.yml` / `*-macos.yml` | 上游自带的其它部署变体，未使用 |
| `.env.example` | 配置模板，密码字段已清空 |
| `nginx/` | 容器内 nginx 配置 |
| `service_conf.yaml.template` | 服务配置模板 |
| `init.sql` | 数据库初始化 |
| `README.md` | 上游说明 |

## 已知结论

- DeepDOC 版面分析/OCR 在 CPU 上解析一篇 13 页 PDF 约 **35 秒**；换成完整 GPU 镜像后 OCR 单项就要 **182 秒**，因此维持 CPU 解析。
- 向量化（bge-m3）始终在 GPU 上，这部分没有变动。
