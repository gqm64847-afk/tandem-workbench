# 构建与测试

[返回首页](../README.md) · [使用手册](guide.md)

## macOS 与 Linux

针对已发布的 Mac 包，请参阅[实体 Mac 验收、Developer ID 签名和 Apple 公证](mac-release.md)。

在仓库根目录使用 Python 3.10 及以上、Node.js 26 和 npm。目标名可用 `darwin-arm64`、`darwin-x64`、`linux-arm64` 或 `linux-x64`。下面以 Apple 芯片 Mac 为例。

```sh
npm ci --ignore-scripts
npm run build
node --test tests/portable.test.mjs
python3 portable/build.py darwin-arm64
python3 tests/portable_archives.py darwin-arm64
```

脚本从 Electron 和 npm 下载固定版本，校验 SHA-256 并缓存至 `.tmp/portable-runtime/`。使用锁文件中 node-pty 的 Mac 预编译组件，Linux 使用匹配架构的 @lydell/node-pty。分发包使用 `release/` 目录，指定多个目标可以连续构建。

在 Mac 上构建时用系统 `codesign` 临时签名并校验。其他系统交叉构建 Mac 时使用 `--signer` 指定 [rcodesign](https://github.com/indygreg/apple-platform-rs/releases) 0.29.0 的路径。Windows 上请使用支持硬链接的 NTFS 工作目录。归档脚本会保留框架内的符号链接。临时签名不包含开发者身份证明或 Apple 公证。

用相应系统的桌面会话解压后运行 `Tandem.app/Contents/MacOS/Tandem --tandem-self-test` 或 `./Tandem/Tandem --tandem-self-test`。测试使用单独的临时目录，检查终端、页面、草稿写入和读回，成功输出 `Tandem desktop smoke OK`。测试不会向 Agent 发送消息。

## Windows

### 准备源码

请在 Windows x64 上运行 PowerShell。示例使用 Node.js 26.5.1 x64、npm 和系统自带的 .NET Framework 4.x 编译器。桌面版需要 Edge WebView2 运行时。托盘版无需 WebView2 SDK。

如果只使用网页版，请跳过 SDK 步骤，直接安装依赖并构建前端。以下示例使用 [NuGet 上的 Microsoft.Web.WebView2 1.0.2903.40](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.2903.40)。

```powershell
New-Item -ItemType Directory -Path .tmp -Force | Out-Null
Invoke-WebRequest -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg' -OutFile .tmp\webview-sdk.zip
Expand-Archive -LiteralPath .tmp\webview-sdk.zip -DestinationPath .tmp\webview
```

如果所用 Node.js 版本不同，请确保对应版本的 LICENSE 文件在 Node 可执行文件旁，或在 desktop 目录下提供匹配版本的 node-vX.Y.Z-LICENSE.txt。

### 构建前端并测试

两种启动器都需要先构建前端。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

### 构建桌面版

默认 SDK 目录为 .tmp/webview。可以给 desktop/build.ps1 传入 -WebViewSdk 指定其他目录。

```powershell
powershell.exe -NoProfile -File .\desktop\build.ps1
powershell.exe -NoProfile -File .\desktop\build.ps1 -Smoke
powershell.exe -NoProfile -File .\desktop\package.ps1
```

### 界面测试

准备 Python 3.12、Playwright、Edge 和 Chrome 后可运行界面回归。部分脚本需要先构建两个发行包或安装对应命令行工具。使用的是合成记录与模拟消息，不会向模型发送真实提示。

```powershell
python -m pip install playwright
python tests/launcher.py
python tests/native_ui.py
python tests/smoke.py
python tests/rich_ui.py
python tests/resize.py
python tests/controls.py
python tests/commands.py
python tests/workbench.py
python tests/transcript.py
python tests/uploads.py
python tests/settings.py
python tests/package_provider.py
python tests/relay.py
python tests/relay_batch.py
python tests/web_ui.py
python tests/web_ui.py --chrome
python tests/recovery_ui.py
python tests/recovery_ui.py --web
python tests/selection_ui.py
python tests/selection_ui.py --web
python -X utf8 tests/reading_ui.py
python -X utf8 tests/reading_ui.py --web --channel chrome
python -X utf8 tests/storage_ui.py
python -X utf8 tests/transfer_ui.py --web
python -X utf8 tests/receipt_ui.py --web
python -X utf8 tests/draft_ui.py
python -X utf8 tests/composer_ui.py
python -X utf8 tests/search_scale.py --rounds 7
node --expose-gc tests/archive_scale.mjs 1400
python -X utf8 tests/endurance.py --web --minutes 5 --interval 12
python -X utf8 tests/installed_recovery_ui.py release/Tandem-0.8.3
python -X utf8 tests/installed_recovery_ui.py release/Tandem-Web-0.8.3 --web
```

### 构建托盘版

构建网页版不需要 WebView2 SDK。在项目根目录完成前端构建后，运行以下命令即可打包并验证 Windows 启动器。测试使用临时账户目录，正式版不包含测试入口。

```powershell
powershell.exe -NoProfile -File .\web\build.ps1
powershell.exe -NoProfile -File .\web\package.ps1
$testApp = powershell.exe -NoProfile -File .\web\build.ps1 -Smoke
python -X utf8 tests/web_launcher.py $testApp
python -X utf8 tests/web_portable.py
python -X utf8 tests/package_provider.py --web
python -X utf8 tests/antigravity_desktop.py release/Tandem-Web-0.8.3 --web
.\release\Tandem-Web-0.8.3\node.exe tests/package_commands.mjs --web
```

使用临时配置及本地模拟的模型端点运行已安装的 CLI，执行 `python -X utf8 tests/installed_agents.py release/Tandem-0.8.3`。也可以换成网页版目录，或追加 `--agents codex claude` 选择已安装的客户端。Kimi 检查未登录提示，其余五个检查两轮消息、会话标识与可用的本机历史。

可用 `release\Tandem-0.8.3\node.exe tests/package_commands.mjs` 在安装了对应七个本机 CLI 的开发机验证原生终端启动和退出。该检查只请求版本号与技能元数据。

安装 Antigravity CLI 后可运行 `python -X utf8 tests/antigravity_desktop.py release/Tandem-0.8.3`。此项回归测试使用隔离目录、临时测试密钥、合成对话和本机模拟模型服务。它会复现旧版编号错误，检查预览、取消、独立发送、重启后续聊和原生导入入口，全程不使用个人账号。

执行 npm.cmd run build 后，用 npm.cmd run web 启动浏览器版开发服务。打开终端打印的一次性链接，在交互终端按回车可获取新链接。命令行启动时可手动填写项目路径，Windows 网页版启动器还提供原生文件夹选择器。单独打开 dist/index.html 或使用 npm.cmd run dev 会显示离线示例。npm start 保留旧版临时连接方式。请勿分享任何启动链接。

### 长时间回归

在完成打包后，可在临时目录中校验并解压两个发行包。前三项使用包内的 Node、前端和服务端模块，另加一个只处理合成对话的测试入口。最后两项分别验证真实暂停时长和本机历史增量扫描。测试不会向个人会话发送消息。

```powershell
python -X utf8 tests/portable_soak.py split --channel msedge --minutes 145 --interval 15 --diagnose
python -X utf8 tests/portable_soak.py reading --web --channel chrome --minutes 138 --interval 30
python -X utf8 tests/portable_soak.py draft --channel msedge --minutes 136 --interval 30
python -X utf8 tests/transfer_ui.py --web --expiry
node --expose-gc tests/archive_scale.mjs 3100 --minutes=150
```
