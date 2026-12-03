# 部署现状（2026-11-29）

| 单元 | 监听 | 说明 |
|---|---|---|
| `citrusscholar-v3-gateway.service` | 0.0.0.0:8083 | PiScholar 现有网关，未修改 |
| `citrusscholar-embed.service` | 0.0.0.0:9301 | bge-m3 ONNX（GPU 1），RAGFlow 嵌入端点 |
| `selfcorpus-api.service` | 127.0.0.1:8084 | 本服务，`Restart=on-failure` |
| `selfcorpus-cycle.timer` | — | 每天 03:00 跑 `cycle` + 七天清理 |

```sh
systemctl --user status citrusscholar-embed selfcorpus-api
journalctl --user -u selfcorpus-api -n 50
```

- 三个单元都在 `default.target.wants` 下，用户已开启 linger，重启后自动拉起。
- `selfcorpus-api` 读取 `%h/selfcorpus/.env`（0600，已 gitignore），只含数据目录、专用 token 与 Evolved 数据集 ID，不含 RAGFlow 或模型 Key。
- 嵌入服务单元使用 `.runtime/embed-gpu-venv`（onnxruntime-gpu 1.22 + CUDA 12 组件），模型与 RAGFlow 记录一致：`BAAI/bge-m3`，1024 维。
- 数据目录 `var/selfcorpus/`：SQLite WAL、`temp/` 已验证全文、`backups/` 校验过的备份。

## 夜间批次

`selfcorpus-cycle.service` 依次执行 `cycle --limit 50 --poll 8` 与 `cleanup --apply`。

- 需要 RAGFlow 凭据才会真正入库；缺失时只做获取，批次状态为 `partial`/`awaiting_ingest`，不会误发布。
- 凭据放在 `%h/selfcorpus/.env.ragflow`（0600，已 gitignore）：`SELFCORPUS_RAGFLOW_BASE`、
  `SELFCORPUS_RAGFLOW_KEY`、`SELFCORPUS_RAGFLOW_CORE_DATASET`。**已配置专用 token**（同 tenant、可单独吊销）。
- 2026-11-29 22:15 用 `systemctl --user start selfcorpus-cycle` 实测：`Result=success`，
  批次完成、清理为空；发布幂等（同一 DOI 同一 PDF 不会重复入库）。

```sh
systemctl --user start selfcorpus-cycle.service   # 手动跑一次
journalctl --user -u selfcorpus-cycle -n 80
sqlite3 var/selfcorpus/selfcorpus.sqlite 'select id,status,release_id from batches order by created_at desc limit 5'
```

## 备份与恢复

```sh
.venv/bin/python -m corpus --data-dir var/selfcorpus backup var/selfcorpus/backups/$(date +%Y%m%dT%H%M%S).sqlite
# 恢复：停服务 → 用备份覆盖 var/selfcorpus/selfcorpus.sqlite → 启动 → status 核对 active_release
```
备份在事务快照上执行并跑 `PRAGMA integrity_check`，失败不会落盘。

## 重建副本（PiScholar 更新后）

```sh
systemctl --user stop citrusscholar-corpus-copy
mv ~/piScholar/CitrusScholar-v3-corpus ~/piScholar/CitrusScholar-v3-corpus.old-$(date +%H%M)
rsync -a --exclude '.runtime' --exclude '.venv' --exclude 'corpus/raw' --exclude 'upstream' \
  --exclude 'apps/desktop/node_modules' --exclude 'apps/desktop/release' \
  --exclude 'apps/desktop/dist-*' --exclude 'apps/desktop/build' --exclude '__pycache__' \
  --exclude '*.dsh-remote-edit-*.tmp' \
  ~/piScholar/CitrusScholar-v3/ ~/piScholar/CitrusScholar-v3-corpus/
cd ~/piScholar/CitrusScholar-v3-corpus
patch -p1 < ~/selfcorpus/deploy/pischolar-adapter/adapter.patch
uv venv .venv --python 3.12 && uv pip install --python .venv/bin/python \
  'fastapi>=0.115,<0.121' 'uvicorn[standard]' 'httpx>=0.27,<0.29' 'pydantic>=2.7,<3' 'PyJWT>=2.8,<3'
ln -sfn ~/piScholar/CitrusScholar-v3/apps/desktop/node_modules apps/desktop/node_modules
cp ~/piScholar/CitrusScholar-v3-corpus.old-*/.runtime/overrides .runtime/overrides   # 或重写
chmod 600 .runtime/overrides
systemctl --user start citrusscholar-corpus-copy
```

补丁若冲突，说明上游改到了同 9 个文件，按新代码手工重接后再更新 `adapter.patch`。

## 分发清单（服务端 + 桌面端）

1. **先服务端**：`selfcorpus-*` 单元、`.env.ragflow`、8083 网关（含 `/corpus/v1/*` 路由）。
   老桌面端连新服务端：正常，只是不上报候选。
2. **后桌面端**：带 `electron/pi/corpus.ts` 的版本（默认开启采集）。
   新桌面端连老服务端：`/corpus/v1/candidates` 404，客户端静默忽略，不影响使用。
3. 桌面端发布走现有通道 `tools/publish_release.py` → `GET /release/v1/latest` → 应用内更新。
4. 用户侧唯一变化：设置里多一个“将阅读过的论文加入自进化库”开关（默认开）。
