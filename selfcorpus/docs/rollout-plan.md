# 上线与回滚

## 模式

| 模式 | 行为 | 开关 |
|---|---|---|
| `legacy`（默认） | 现有 PLOS/EPMC 路径，不调用新来源 | `SELFCORPUS_RESOLVER=legacy` |
| `shadow` | 只查询、排序、记录位置；**不下载、不入库** | `SELFCORPUS_RESOLVER=shadow` |
| `v2` | 完整新管线：解析 → 许可 → 归一化 → 入库 | `SELFCORPUS_RESOLVER=v2` |

## 推进顺序

1. **legacy 保持运行**，确认现有批次与发布不受影响。
2. **shadow 跑满 50 篇基准**，输出位置矩阵与来源贡献。
3. 对比 legacy 与 shadow 的结果差异，确认新来源确实带来增量。
4. **隔离 Dataset**（`citrus-normalization-test`）完成上传 → 解析 → 检索。
5. 单篇 **canary**：1 篇真实文献走完整 v2 流程并发布。
6. 小批量（5 篇）→ 观察 24 小时。
7. 切换默认，保留 legacy 回退开关。

## 回滚

| 触发 | 动作 |
|---|---|
| 许可误放行 | 立即切回 legacy；`corpus revoke` 撤出受影响 DOI |
| 重复上传 | 切回 legacy；核对 `ragflow_documents` 与批次清单 |
| 解析质量不达标 | 切回 legacy；保留已下载 artifact 供分析 |
| 服务异常 | 切回 legacy；`systemctl --user restart` 对应单元 |

回滚**不做**的事：不删除新表、不自动删除已上传文档、不改动 legacy 代码。

## 预算与背压监控

- `corpus budget` 查看各来源当日用量、熔断状态。
- 每日报告：来源调用数、失败率、下载字节、OpenAlex 费用、队列深度。
- OpenAlex 免费额度耗尽只暂停 OpenAlex，其他来源继续。

## 密钥

- `OPENALEX_API_KEY` 只存在于 `.env`（600）。
- `/rate-limit` 响应体会回显 key，**禁止写日志**。
- 任何错误信息不得包含 key。

## 当前状态（2026-12-02 晚）

- `selfcorpus-cycle-v2.timer` 已启用，每天 04:10 运行（legacy 03:00 之后）。
- 入库前有三道去重：`core_registry` DOI → 已入库 DOI → **正文相似度探针**（对 Core 全库检索，阈值 0.60）。
- 探针实测：重复论文 0.733，不同论文 0.41–0.49，区分明显。
- `core_registry` 由 Core 数据集正文重建：1,858 → 1,899（Core 有 3,166 篇无 DOI 的笔记/方法文档，无法纳入）。
