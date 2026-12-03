# CitrusScholar v0.9.1 验证记录

当前为远端源码和构建阶段，不是已发布版本。现有网关、资料库和 Windows 安装未被替换。

## 事件与界面

| 来源 | 桌面投影 |
| --- | --- |
| Pi agent_start、turn_start | 生成独立运行及轮次标识，激活执行状态 |
| user message_start | 插入新的用户轮次；未出队消息只计入 Pi 队列 |
| text_delta | 按消息及内容块生成正文 |
| 供应商 thinking_delta | 独立的「模型推理」，默认折叠；不读取推理签名 |
| tool_execution_start/update/end | 调用 ID 归属、相邻同类分组、脱敏详情、真实失败及耗时 |
| turn_end | 对比该轮前后文件指纹，递归收录 outputs 内的改动 |
| agent_settled | 整体终止，停止动效 |

会话历史使用 Pi 原生记录及事件检查点。窗体通过会话 ID 分离流式状态；资料库、上下文面板与聊天独立。旧版交互参考 `01_src/web/assets/turn_rail.js`、`session_files.js` 及界面指南，适配 React/Electron 接口，不引入旧版全局状态机。

首次启动可选择数据目录。旧数据留在原地。登录后可运行科研环境检测，确认后安装 Python/R 依赖到独立 `CitrusScholar_env`。未发现 Conda 时提供官方 Miniforge 下载页面，不静默执行第三方安装器。

## 已验证

- 远端生产 Vite、Electron TypeScript 构建通过，渲染端独立 TypeScript 检查通过。
- 模块测试（6 项）覆盖 nested SVG 自动登记、SQLite 兼容、字节一致导出、软链接拦截、Conda 检测与模拟安装/修复。
- 真 Pi 1.7.0 会话配模拟模型流验证排队、历史重开及 ID、调用失败、脱敏。
- 真实 Firefox 组件测试验证双侧面板开关、拖拽、宽度记忆、大小窗口布局，以及百轮导航与返回最新的回调。
- 较早构建产出 Windows 0.9.1 解包目录，但隔离启动提前退出。未据此认定 Electron 交互通过。

## 尚待验收

- Windows 干净配置下的真实启动、首次目录选择和 Python/R 依赖安装，macOS 打包。
- 实际网关科研问答、长推理、20 次以上工具调用、取消/排队/切会话、真实绘图预览与另存为、完成的交互截图和录屏。
- 当前桌面 Pi 档位只声明文本输入，图形客户端预览与模型视觉输入是不同能力。目前没有端到端图像输入证据。
- 自动登记当前覆盖会话 outputs 子树。会话目录其他位置的文件不会由自动收录流程认作产物。

源码回滚包路径保存在 `.runtime/backups/ui-091-YbxICOTb`，SHA256SUMS 已在远端校验。
