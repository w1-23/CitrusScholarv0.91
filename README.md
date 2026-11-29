# CitrusScholar v0.91

CitrusScholar 是本地优先的科研桌面助手。你可以把文件拖进会话，在资料库中预览 PDF 首页、图片和工作表，用内置科研环境检查数据、绘图，再结合共享知识库、学术索引和公开网页核对来源。

## 安装与使用

1. 在 [GitHub Releases](https://github.com/w1-23/CitrusScholarv0.91/releases/tag/v0.91-review11) 下载 `CitrusScholar-0.91-review11-x64.exe`，并可用同页的 SHA-256 文件校验。
2. 在 64 位 Windows 上运行安装程序。打开后用现有账号登录，或用单次邀请码注册。服务需能从你的网络访问。安装包不包含账号或服务器密钥。
3. 需要本地科研计算时，打开左侧指南针，在「本地科研工作区」选择「一键安装科研环境」。应用创建专用 Python venv 并优先从镜像下载依赖，不要求预先安装 Conda。R 可单独准备。

本次发布为 Windows x64 预发布版。没有同步发布新的 Windows ia32 或 macOS 安装包。

## 桌面工作台

- 从左侧开启新会话和资料库，用轮次刻度跳转到历史提问。将鼠标放到刻度上即可预览摘要。
- 用 `Ctrl` + `+` / `−` 缩放，`Ctrl+0` 恢复。当前、象牙白、暗夜主题独立可选。
- 从窗口底部查看上下文、请求用量和缓存。会话日志只能通过底部会话菜单手动导出，默认不含消息正文、附件，不会自动上传。
- 附件和生成文件留在本地资料目录。向模型发送的问题和工具调用所需的数据仍会按工作流发往服务端。不要把「本地资料库」理解为完全离线。

## 开发与部署

- 桌面端位于 `apps/desktop`。使用 Node.js 22.19+，运行 `npm ci`、`npm run build`、`node --test tests/*.test.mjs`。`npm start` 启动编译后的 Electron 应用。
- 服务端位于 `server`，需要 Python 3.11+。在独立虚拟环境中安装 `server` 的依赖，进入 `server` 后运行 `python -m uvicorn app.main:app --host 127.0.0.1 --port 8083`。模型、知识库和公网工具需分别配置，示例见 `deploy/env.example`。对外使用时应在受信 HTTPS 反向代理后提供服务。
- 本仓库是 V3 的源码快照，不包含运营语料、账户库、现网配置、密钥、会话或生成产物。GitHub Release 中的桌面包是已经构建和验证的分发产物。公开源码不包含未单独核对分发权限的可选技能素材。

更多细节见 [架构与数据流](docs/architecture.md)。仓库自有源代码沿用 [MIT 许可](LICENSE)，第三方依赖、技能及素材适用各自许可。运营网关当前并未启用公开 PDF 的自动正文提取，依赖 JavaScript 渲染的页面也可能只能打开原链接。这不影响本地 PDF 预览。
