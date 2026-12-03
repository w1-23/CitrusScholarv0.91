# 解析负载与 GPU 实测结论（2026-12-03 更新）

## 一句话结论

**解析留在 CPU，GPU 只做向量化。** 同一篇 PDF 实测：CPU 35 秒，GPU 反而 182 秒（还只跑完 OCR）。

## 实测对比

测试对象：`var/selfcorpus/temp/a35d8f3c…pdf`，1.03 MB，13 页，30 chunk。

| 方案 | 镜像 | 结果 |
|---|---|---|
| **CPU（当前）** | `infiniflow/ragflow:v0.20.5-slim` | **35 秒** 完成，30 chunk |
| GPU OCR | `infiniflow/ragflow:v0.20.5`（含 torch 2.7.1+cu126） | **OCR 单项 182 秒**，仍未结束 |

GPU 方案里 `det.onnx`、`rec.onnx` 确实跑在 CUDA 上（日志 `uses GPU`，显存从 17 MiB 涨到 1.4 GB），但出现两个问题：

1. `layout.onnx`、`tsr.onnx` 仍然回落到 CPU——`deepdoc/vision/ocr.py::cuda_is_available()` 里 `torch.cuda.device_count() > device_id`，而版面/表格识别构造时没有传 `device_id`（`None`），比较直接抛异常被吞掉，于是返回 False。
2. ONNX Runtime 的 CUDA EP 对「每页一张小图」的 OCR 场景收益为负：显存 arena 限 512 MB，页级传输与同步开销远大于计算量。

因此 GPU 解析在这个工作负载上**慢 5 倍**，不做。

## 现在的负载分布

| 环节 | 位置 | 资源 |
|---|---|---|
| 版面/OCR（DeepDOC） | `ragflow-server` 容器 | CPU |
| 向量化 | 宿主机 `embedding_server.py --device cuda` | GPU 1（约 4.6 GB） |
| JATS/TEI→Markdown、pdftotext | 宿主机 `selfcorpus/.venv` | CPU 单线程，很轻 |

## 已生效的限流（防止再次功率尖峰）

| 项 | 值 |
|---|---|
| `DOC_BULK_SIZE` | 2 |
| `EMBEDDING_BATCH_SIZE` | 8 |
| 入库并发 | 1–2 |
| 重型 PDF | 优先 `pdftotext` 轻量通道 |
| 失败重试 | 指数退避 `retry_wait` |

## 保留的唯一完整版本

- 镜像：`infiniflow/ragflow:v0.20.5-slim`（原版，无自建层）
- 编排：`docker-compose.yml`，端口只保留 `${SVR_HTTP_PORT}:9380`；80/443/5678/5679/9382 已注释（宿主机 80 被 nginx 占用）
- 备份：`docker-compose.yml.bak-20261203`（唯一一份，改动前原样）
- 已删除：自建 `Dockerfile.gpu`、`docker-compose.yml.bak-gpu`、临时 GPU 预留配置
- 临时测试数据集（`gpu-check`、`cpu-timing`、`gpu-parse-probe`）均已删除

## 如果以后真要 GPU 解析

两条路，都需要改 vendor 代码，当前不做：

1. 自建镜像：slim + torch(cu12x) + cuDNN9/cuBLAS，并给 `LayoutRecognizer`/`TableStructureRecognizer` 传 `device_id=0`；
2. 换用 RAGFlow 较新版本，其 DeepDOC 已支持设备参数透传。

前提是先解决整机负载下的掉电问题——GPU 解析只会把 CPU 压力换成 GPU 压力，不改变总功率峰值。
