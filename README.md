# Tandem

**一个窗口，多个编程 Agent。** 在 macOS、Linux、Windows 桌面或本机浏览器中并排使用 Codex、Claude Code、Antigravity 等工具。每一栏独立保留会话、草稿、模型和推理强度。

[English](docs/README.en.md) · [使用手册](docs/guide.md) · [构建与测试](docs/build.md) · [参与贡献](CONTRIBUTING.md) · [MIT 许可证](LICENSE)

![Tandem 分屏示例，左栏展示图片和文件，右栏展示 Markdown 表格和代码](docs/images/rich.png)

*上图由合成会话生成。模型名称和剩余额度为演示数据。*

## 下载

| 系统 | 下载 0.8.3 |
| --- | --- |
| macOS 13 及以上 | [Apple 芯片](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-macOS-arm64.zip) · [Intel](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-macOS-x64.zip) |
| Linux 桌面 | [x64](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-Linux-x64.tar.gz) · [ARM64](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-Linux-arm64.tar.gz) |
| Windows x64 | [桌面版](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-Windows-x64.zip) · [网页启动器](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-Web-0.8.3-Windows-x64.zip) |

所有包自带运行环境。Mac 版已通过[两种架构的云端启动测试](docs/mac-release.md)。当前采用本地临时签名，未经 Apple 公证，系统可能阻止打开。Linux 版面向支持用户命名空间的 glibc 桌面系统。请先[查看安装说明](docs/guide.md)，再安装和登录所需的 Agent 客户端。

## 从一次代码审查开始

1. 选择项目，在左栏打开 Codex 会话，在右栏打开 Claude Code。
2. 选中一段回复，点击「转给 Agent」。可以只把摘录放进右侧输入框，编辑后再发送。
3. 按 `Ctrl + K` 跨项目搜索历史，按 `Enter` 跳到原消息。`Ctrl + F` 只查找当前会话。

两栏的历史独立同步。转交时只发送你确认的内容。另一个 Agent 的工具权限、附件和草稿不会随摘录传递。

## 从源码启动网页版

安装 Node.js 26 和 npm 后，在仓库根目录运行以下命令。macOS 和 Linux 上将 `npm.cmd` 换成 `npm`。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run web
```

用本机的 Edge 或 Chrome 打开终端打印的一次性链接。链接含有授权信息，请勿转发。服务运行在本机回环地址，关闭终端即可结束该服务。

- **只体验界面**　运行 `npm.cmd run dev` 进入离线示例。示例不会调用模型。
- **接入本机 Agent**　先安装并登录需要的命令行客户端，在「设置 → Agent 管理」查看识别结果。
- **使用自定义服务商**　打开「设置 → 服务商」，选择兼容协议、地址和模型。该连接使用独立会话。
- **构建桌面应用**　按照[构建说明](docs/build.md)生成桌面版或托盘启动器。仓库中只提供源码，构建产物位于 `release/`。

## 主要能力

| 工作流 | 支持内容 |
| --- | --- |
| 会话与阅读 | 按 Agent 分组、组合筛选、全文定位、分栏滚动、可选的阅读位置恢复 |
| 文件与消息 | Markdown、代码高亮、图片预览、本地文件打开、拖放和粘贴、分块传输与暂停 |
| 工具与命令 | `/` 命令、`$` 技能、`@` 转交、内置终端、工具授权和公开执行摘要 |
| 草稿与恢复 | 分栏撤销与重做、[跨标签草稿对比](docs/images/drafts-narrow.png)、回执核对、[带上下文续聊](docs/images/recovery-narrow.png) |
| 模型与服务 | 本机客户端、ACP、OpenAI 兼容接口、Responses 和 Anthropic Messages |

模型、历史来源、工具、附件读取能力和额度信息取决于所选客户端或服务商。[查看各 Agent 的支持范围](docs/guide.md#同步范围)

## 本机数据

- Tandem 读取配置的本机 Agent 历史。桌面和网页版各自保存草稿及偏好。Windows 版使用当前账户的 DPAPI 保护存档。
- 发送消息、转交内容和调用工具时，所选服务可能接收相应数据。发送前请确认服务地址、附件和项目权限。
- 请保持服务仅供本机使用，避免把端口转发到公网或局域网。提交问题时请移除密钥、启动链接和真实聊天记录。详见[安全说明](SECURITY.md)。

## 许可证

Tandem 原创代码采用 [MIT](LICENSE) 许可证。依赖、字体及品牌标识保留各自的许可和权利，详见[第三方声明](THIRD_PARTY_NOTICES.md)。
