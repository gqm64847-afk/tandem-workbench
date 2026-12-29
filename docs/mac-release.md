# Mac 真机验收与 Apple 公证

脚本固定使用 [Tandem 0.8.3 发布页](https://github.com/gqm64847-afk/tandem-workbench/releases/tag/v0.8.3) 的两份 Mac ZIP。首次运行时会下载所选架构的文件。已有 ZIP 可放在 `release/`，或通过 `--source` 指定所在目录。每次都按内置 SHA-256 核对。原 ZIP 保留不变。

## 0.8.3 验证记录

2026 年 12 月 29 日，GitHub 托管的 macOS 虚拟机下载了两份原始发布包。以下报告的 SHA-256 均与 GitHub Release 一致。测试覆盖应用签名校验、隐藏窗口启动、原生终端、草稿写入与读回、关闭回执。

| 架构 | macOS | 运行记录 | 包摘要与结果 |
| --- | --- | --- | --- |
| Apple 芯片 | 15.8.3 | [通过](https://github.com/gqm64847-afk/tandem-workbench/actions/runs/52541098840/job/162558832865) | [查看报告](verification/0.8.3/macos-15-arm64.json) |
| Intel | 15.8.3 | [通过](https://github.com/gqm64847-afk/tandem-workbench/actions/runs/52541098840/job/162558832597) | [查看报告](verification/0.8.3/macos-15-x64.json) |
| Apple 芯片 | 26 | [未获分配运行器](https://github.com/gqm64847-afk/tandem-workbench/actions/runs/52541670850/job/162560830536) | 未启动测试 |
| Intel | 26.7.3 | [通过](https://github.com/gqm64847-afk/tandem-workbench/actions/runs/52541670850/job/162560830980) | [查看报告](verification/0.8.3/macos-26-x64.json) |

两份包仍使用临时签名，未获 Apple 公证。尚未在实体 Mac 上验证，也未测试从访达首次打开时 Gatekeeper 能否放行。

## 在实体 Mac 上验收

在 macOS 13 或更高版本的图形桌面登录普通用户。需要 Xcode Command Line Tools 和 Python 3.9 以上版本。使用原生终端，避免 Rosetta。可以只下载 [mac_release.py](../portable/mac_release.py) 在单独的新目录里运行。以下命令从仓库根目录执行。单独下载脚本时，请在该目录运行并省去命令中的 `portable/`。

```sh
python3 portable/mac_release.py test --physical
```

Apple 芯片和 Intel 各需一台匹配的 Mac。`--physical` 表示操作者确认这是实体设备。脚本还会检查机型、处理器、系统虚拟化标志、当前图形会话和转译状态。这些标志只能辅助核对设备。发现虚拟机或信息不足时，脚本拒绝生成真机记录。在云端运行时省略 `--physical`。

脚本验证应用签名并用临时目录启动隐藏窗口，检查原生终端、渲染进程、草稿保存与读回、关闭回执。它不会调用已登录的 Agent。成功后生成 `release/mac-verification/<架构>-physical-test.json`。报告包含系统版本、机型、架构、包摘要和结果，不收集设备序列号、用户名或聊天记录。原包只带临时签名，首次下载的 Gatekeeper 验收要使用下方的公证包。

## 用本机钥匙串签名

使用有权发布本应用的 Apple 开发者团队。钥匙串中需要带私钥的有效 [Developer ID Application](https://developer.apple.com/developer-id/) 证书。用 `security find-identity -v -p codesigning` 在本机检查。确保该团队只有一个匹配身份。准备好 [Apple 公证服务](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) 的钥匙串凭据。若还没有配置，可在 Mac 终端交互式运行 `xcrun notarytool store-credentials Tandem`。不要把密码、证书或私钥发到聊天中或提交到仓库。

将以下 Team ID 替换成自己的十位标识。已有其他钥匙串配置名时，请把 `Tandem` 换成该名称。两份包可在同一台 Mac 上签名和提交给 Apple。

```sh
export APPLE_TEAM_ID='YOURTEAMID'
python3 portable/mac_release.py notarize --arch arm64 --profile Tandem
python3 portable/mac_release.py notarize --arch x64 --profile Tandem
```

脚本从原生模块、内嵌程序和框架逐层签到主应用，启用强化运行时、可信时间戳和 Electron 所需的 JIT 权限。主应用另有用户触发终端登录所需的自动化权限。提交后会保存 `<架构>-submission.json`。等待超时或装订中断时，在原机使用相同的配置与输出目录继续，无需重新提交。

```sh
python3 portable/mac_release.py resume --arch arm64 --profile Tandem
```

Apple 拒绝时，用 `xcrun notarytool log 提交编号 --keychain-profile Tandem` 在本机查看原因。修复后再提交。`*-submitted.zip` 是等待公证的中间文件，请勿分发。只有取得 `Accepted`、装订票据并通过解压复查后，才生成 `*-notarized.zip` 和对应 SHA-256。已存在的提交记录与成品会保留。确需新提交时用 `--out` 选择新目录。

## 验证最终成品

将本架构的 `*-notarized.zip` 和 `<架构>-submission.json` 放入测试机的 `release/mac-verification/`，指定同一 Team ID。分别在匹配的实体 Mac 上运行。

```sh
python3 portable/mac_release.py verify --physical
```

检查包括证书所属团队、签名、时间戳、票据、Gatekeeper 评估和桌面回归。真机报告为 `<架构>-physical-verify.json`。发布前还应在干净的 Mac 用户环境中用浏览器下载最终 ZIP，通过访达解压，首次启动并核对项目选择、拖放、快捷键和退出恢复。自动化报告不涵盖这次手动体验检查。请保留 Gatekeeper 的默认保护。

## GitHub 托管测试与签名

打开 [Mac release checks](https://github.com/gqm64847-afk/tandem-workbench/actions/workflows/macos.yml)，选择 Run workflow 和 main 分支。可查阅[工作流配置](../.github/workflows/macos.yml)。默认只下载已发布的 ZIP，在两种架构的 [GitHub 托管虚拟机](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) 上执行验收。默认测试 macOS 26，勾选 `test_macos_15` 可另外验证 macOS 15。报告标记为 GitHub Actions。

若选择在 GitHub 签名，请先为 `macos-notarization` 环境限制允许部署的分支为 `main`，设置审核人，再通过仓库 Settings → Environments 添加以下环境机密。

| 名称 | 内容 |
| --- | --- |
| `APPLE_TEAM_ID` | 10 位开发者团队标识 |
| `MACOS_CERTIFICATE_P12_BASE64` | 带私钥的 Developer ID Application 证书导出文件，用 Base64 编码 |
| `MACOS_CERTIFICATE_PASSWORD` | 导出文件的密码 |
| `ASC_KEY_ID` | App Store Connect 团队 API 密钥的 Key ID |
| `ASC_ISSUER_ID` | 团队密钥的 Issuer ID |
| `ASC_KEY_P8_BASE64` | 对应的 .p8 私钥文件，用 Base64 编码 |

仅当选择 `notarize` 时，工作流才导入凭据并向 Apple 提交两份应用。验证前会清理临时钥匙串与密钥文件。成功的工作流会保存经验证的包和报告，不会修改 GitHub Release。云端运行器是临时环境，等待中断时请先用日志中的提交编号核对结果。本机 `resume` 依赖原有中间文件。

## 离线开发测试

`python3 tests/mac_release_test.py` 检查输入不符、虚拟机误报、拒签、中断恢复和临时凭据清理等逻辑。测试使用模拟结果，不能作为真机报告或 Apple 公证凭证。
