# 参与贡献

欢迎提交可复现的问题、文档修订和小范围改进。提交问题时请写明 Windows 版本、启动方式、Agent 名称及版本、复现步骤、期望和实际表现。使用测试数据举例，先删去本机绝对路径、账号信息、授权链接与对话内容。

## 开发检查

在 Windows x64 和 Node.js 26 环境中，从仓库根目录执行以下命令。

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd test
```

- `src/` 包含 React 界面、分屏阅读和本机同步逻辑。
- `server/` 包含本机服务、Agent 适配器、权限、存档和传输逻辑。
- `desktop/` 和 `web/` 包含两种 Windows 启动器及其打包脚本。
- `tests/` 包含 Node 测试、隔离的模拟服务和 Playwright 用例。详见[构建说明](docs/build.md)。

修复问题时请提供最小回归用例。涉及消息发送的测试请使用独立目录、虚构内容和回环服务。变更界面时请核对分屏、单栏和窄屏，检查键盘操作、未发送草稿及切换会话后的焦点。

## 提交变更

请在分支上完成修改。提交前检查 `git diff --cached` 和 `git status --short`，排除真实会话、密钥、截图中的个人信息和生成文件。拉取请求请说明改动目的、复现步骤、验证结果和未覆盖的情况。安全问题请参见[安全说明](SECURITY.md)。

## Contributing in English

Issues and pull requests in English are welcome. Include reproduction steps with synthetic data, expected behavior and test results. Run the checks above and review staged files for sensitive information before sharing them.
