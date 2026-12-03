# 许可策略（双闸门）

自动入库硬门槛：**CC BY 4.0 / CC0 1.0**。不以提高入库量为理由放宽。

## 闸门 A：可获取性（下载前）

| 检查 | 不通过 |
|---|---|
| 只走官方渠道（PMC：Cloud Service / OAI-PMH / E-Utilities / BioC） | `access_denied` |
| 公开可访问，无登录 / 付费墙 / 验证码 | `access_denied` |
| URL 为 HTTPS、无凭据、非私网、端口 443、主机在白名单 | `unsafe_url` |
| 来源未熔断、当日免费额度足够 | `circuit_open` / `quota_exhausted` |

闸门 A 失败**不下载**，也不换取任何“绕过”手段。

## 闸门 B：索引许可（下载后）

证据必须可追溯，且与**具体版本**绑定：

| 来源 | 证据 | 规则 |
|---|---|---|
| PLOS | 文章页面许可 | 现有逻辑不变 |
| JATS（EPMC / PMC） | `<permissions><license xlink:href>` 精确 CC 链接 | 仅 `/licenses/by/4.0` 与 `/publicdomain/zero/1.0` |
| **PMC S3** | JATS 许可 **×** 同版本 JSON `license_code` | 两者一致才放行；不一致 → `license_unverified` |
| OpenAlex | `best_oa_location.license` | **只是线索**，不能单独作为证据 |
| Unpaywall | `oa_locations[].license` | **只是线索** |

## 判定结果

| verdict | 含义 | 处理 |
|---|---|---|
| `verified` | 证据完整且 ∈ 白名单 | 进入归一化 |
| `license_unverified` | 有线索但证据不足 | 人工队列，不自动入库 |
| `license_denied` | 明确非 CC BY / CC0 | 拒收 |
| `version_conflict` | 声明版本与证据版本不一致 | 人工 |

## 版本语义（PMC）

- `is_manuscript=true` → 作者稿（`accepted`），不得当作正式版。
- `version` 数字不代表发表先后，只是包序号。
- `is_historical_ocr=true` → 降级，需人工。
- `is_retracted=true` → 直接拒收。

## Tier B（默认关闭）

若将来允许位置级证据，必须**显式**开启 `SELFCORPUS_LICENSE_TIER_B=1`，并在 `license_evidence` 记录 `evidence_kind=location_metadata`。默认关闭时，位置级线索一律进 `license_unverified`。

## 撤回

`revocations` 表优先级最高：命中即不可入库；已发布文档通过 `corpus revoke` 撤出清单。

## Tier B 已启用（2026-12-02 决策）

`SELFCORPUS_LICENSE_TIER_B=1`。规则：

| 来源 | 证据 | 记录方式 |
|---|---|---|
| OpenAlex / Unpaywall 位置声明 `cc-by` / `cc0` | 位置元数据 | `license_evidence.evidence_kind = location_metadata`，`evidence_url` 记落地页 |
| 其它声明（`other-oa`、空、nc/nd） | 仍拒绝 | — |

风险已知：位置元数据不等于文件内许可证明。因此：

1. 每条 Tier B 入库都留 `location_metadata` 证据，可事后审计；
2. 一旦发现误判，`corpus revoke <doi>` 立即撤出清单；
3. JATS/PLOS 等文件内证据仍是首选，Tier B 只在没有文件内证据时使用。

