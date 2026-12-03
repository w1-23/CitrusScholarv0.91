# PiScholar 接入契约

- SelfCorpus 独立接收 `POST /corpus/v1/candidates` 与 `GET /corpus/v1/candidates/{candidate_id}`。使用 Gateway 专用 Bearer，不下发 Desktop。`Idempotency-Key` 对应唯一 `event_id`，相同请求返回原响应，复用事件 ID 发送不同候选返回 409。
- 已启用候选采集的用户才投递。搜索仅记录发现，不排获取任务。真实读取且能确认论文身份后投递 read，结构化最终引用或用户明确收录时提升优先。候选不携带聊天、附件、正文或本地路径，可选研究主题不存储。
- 现有 Desktop 尚未生成这些结构化事件，也没有配置挂载点能无修改地接入。需要独立的 Gateway 转接或边缘路由，以及最小的 Desktop 工具/引用事件扩展。不得改 Agent Loop、Session、Compaction 或 Skills 加载。
- 已确认 v0.20.5 支持 `document_ids`。Evolved 使用受限独立 Dataset，白名单为空或取不到清单时跳过 Evolved。检索及来源/Chunk 回查均检查当前允许的文档和撤销记录，不允许按任意文档 ID 直接读，也不为 Evolved 伪造 Core 式 Markdown 字符偏移。现有 Core 查询及回查保持不变。
