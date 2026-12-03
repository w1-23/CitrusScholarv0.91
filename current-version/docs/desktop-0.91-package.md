# CitrusScholar 0.91 桌面包

界面及安装包名称为 `0.91`，内部语义化版本为 `0.91.0`。源图 SHA-256 为 `f69b28909c47e5749b4bc99368b43629b48bc18a3a4df12fa2210d5c3bcc2063`。安装器、卸载器、Windows 应用图标派生自同一图；Electron 窗口使用原 PNG。没有更改原有安装、用户配置或稳定发布通道。

| 平台 | 安装包 | 状态 |
| --- | --- | --- |
| Windows 64 位 | `CitrusScholar-0.91-x64.exe` | x64 应用 PE `0x8664`，隔离启动至登录页 |
| Windows 32 位 | `CitrusScholar-0.91-ia32.exe` | ia32 应用 PE `0x014c`，在 Windows x64 的 WOW64 下隔离启动至登录页，未验证原生 32 位 Windows |
| Linux x64 | `release/0.91-final/CitrusScholar-0.91-x86_64.AppImage` | 已构建并校验，未做桌面 GUI 验收 |
| macOS Apple Silicon / Intel | `CitrusScholar-0.91-arm64.dmg` / `CitrusScholar-0.91-x64.dmg` | 运行矩阵就绪，尚无授权可用的原生执行器，未生成 |

两个 Windows 安装包及应用附图同源。NSIS 的引导程序自身是 32 位，与安装后的应用架构不同。Win32 包使用 Electron 43.8.13，原因是 Electron 44 起不再提供 Windows ia32 发行包。Win32 的 Conda、Python、R 安装未验证。

Windows 安装包未签名。登录页启动 smoke 不是实际账号登录或全流程 Agent 端到端验收。

SHA-256：

- Windows x64 `0b92c9830cae61c39fd25bbe086a0fb74f34d50df437cb182ab7986c9ff32d86`
- Windows ia32 `93acc62b869c3b4e76cd4f20056ec388f6546e04b6546ee9807eca7756cfbbd7`
- Linux x64 `274fad45cd4bc200cc72c9ab086b8564ec2d2a7f02c94ccd6805645e78a61256`
- 同源构建输入压缩包 `.runtime/desktop-0.91-final-input.tar.gz` 为 `df49198bd26931f25a8d6b893bd817f384b8b98c974c0850bb4ee4f76ed51a5c`

## macOS 原生交接

在安装 Node 22 的 Mac 上准备同一份已校验的构建输入及 `tools/build-macos-091.sh`，执行 `bash build-macos-091.sh desktop-0.91-final-input.tar.gz ./release-0.91-macos`。脚本在隔离目录构建两个架构，用 `hdiutil verify` 检查磁盘镜像，输出文件及 SHA-256，不覆盖已有同名但内容不同的安装包。脚本语法和非 macOS 拒绝行为已验证，原生运行和登录页仍待有 Mac 后完成。正式分发签名、公证及两个架构的真机启动验证独立于镜像结构检查。
