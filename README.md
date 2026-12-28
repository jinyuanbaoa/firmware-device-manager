# 固件与设备管理

基于 Tauri + React + TypeScript 开发的跨平台桌面应用，用于搜索固件、管理局域网设备及执行设备升级。

## Windows 下载与运行条件

Windows 10 / 11（x64）用户可从 [最新发布页](https://github.com/jinyuanbaoa/firmware-device-manager/releases/latest) 选择以下版本。

- **免安装版** 已有 WebView2 Runtime 时，下载带版本号的 EXE，双击运行。
- **含 WebView2 离线版** 下载文件名含 `with-WebView2-x64` 的 ZIP，完整解压后双击 `Start.cmd`。缺少运行时时，脚本会使用包内的微软安装程序安装，再启动软件。
- **界面运行时** 需要 Microsoft Edge WebView2 Runtime。在 Windows 设置的应用列表中搜索该名称。缺少时，从[微软官网下载](https://developer.microsoft.com/zh-cn/microsoft-edge/webview2/) Evergreen 独立安装程序（x64），安装后重新打开软件。
- **设备连接** 搜索和管理设备时，请连接设备所在的局域网，选择对应网卡，并允许软件通过防火墙访问该网络。
- **密码** 在设备面板底部分别填写设备密码和 SSH 密码（root）。SSH 升级和日志下载的 SSH 备用连接使用后者。填写或修改后，下一次操作立即生效，无需重启。

直接运行 EXE 无需安装 Node.js、pnpm 或 Rust。若窗口打开后白屏，请先检查 WebView2 Runtime 是否已安装并更新。问题仍然存在时，请在 [Issues](https://github.com/jinyuanbaoa/firmware-device-manager/issues) 提供 EXE 文件名、Windows 和 WebView2 Runtime 版本及截图。

## SSH 连接测试与启动诊断

选择一台设备，在设备面板底部填写 SSH 密码（root），点击 **测试 SSH 连接**。测试只检查登录，不执行升级。修改密码后可立即重试。

Windows 启动日志位于 `%LOCALAPPDATA%\FirmwareDeviceManager\startup.log`。在资源管理器地址栏粘贴该路径即可查看。离线包也提供 `Export-Diagnostics.cmd`，双击可在解压目录生成 `startup-diagnostics.txt`。日志记录应用、Windows 和 WebView2 版本及启动事件，不记录密码。白屏时请附上日志和截图。

## 功能特性

- 🔍 快速搜索版本号和项目名称
- 📋 一键复制文件路径
- 🖥️ 支持 Windows 和 macOS 平台
- 📁 在文件管理器中打开文件夹
- 📡 按 UfaceOS 局域网协议搜索设备
- ⬆️ 选择搜索到的固件并通过 TCP 直接升级设备

## 设备升级流程

1. 点击“搜索设备”，选择局域网内的目标设备。
2. 搜索固件文件；需要密码的设备先填写设备密码。
3. 点击文件右侧的“升级”并确认。工具会依次开启数据推送、传输文件、结束推送并下发升级命令。

升级方式可选择“协议升级”或“SSH”。SSH 模式会通过 SFTP 将固件上传到 `/data/upgrade/<固件文件名>`，随后在设备上后台执行 `/script/firmwareupgrade <远端固件路径>`；执行日志保存在设备的 `/tmp/firmwareupgrade.log`。

在设备搜索栏选择网卡和搜索协议，再点击“搜索”。默认使用广播，向 UDP `37020` 发送请求，通常在本机 UDP `37012` 接收响应。选择“组播”后，工具经所选网卡向 `239.255.255.100:37010` 发送搜索请求，并加入 `239.255.255.99:37011` 接收设备响应。Windows 防火墙首次运行时需要允许局域网访问。升级期间请勿关闭工具或断开设备网络。

## 失败原因排查

升级、激活、改密、重启、重置、改 IP、日志下载等操作失败时，"操作结果"列会显示具体原因（包含失败阶段、设备返回的错误码与消息、目标 IP、升级包路径等），并出现"详情"链接。点击链接或失败提示条可打开详情窗口，查看后端返回的完整原始错误、排查建议，并可一键复制全部信息。HTTP 类操作失败还会带出状态码与设备响应体。

英文界面下，后端中文错误会附上英文对照，原始错误仍完整保留，方便发给设备厂商排查。

## 开发环境要求（仅源码开发和构建）

以下为已验证的构建环境。

- Node.js 24.14.0
- pnpm 11.25.0
- Rust 1.98.1（Windows MSVC）
- Windows 下还需安装 Visual Studio Build Tools 的“使用 C++ 的桌面开发”工作负载和 WebView2 Runtime。

## 安装依赖

```bash
pnpm install
```

## 开发调试

```bash
pnpm run tauri dev
```

## 构建应用

```bash
pnpm run tauri build
```

如果直接用 cargo 构建（不经过 Tauri CLI），必须启用 `custom-protocol`，否则 exe 会去连 `http://localhost:1421` 开发服务器而不是加载内嵌前端：

```bash
npm run build
cd src-tauri
cargo build --release --features custom-protocol
```

## 技术栈

- **前端**: React 19 + TypeScript + Vite
- **后端**: Tauri 2 + Rust
- **UI**: 原生 CSS

## 许可证

MIT
