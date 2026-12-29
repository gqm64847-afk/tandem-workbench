# 安全说明

Tandem 可以读取本机历史、传递附件并启动命令行工具。仅在信任的系统账户中运行你检查过的代码。

- 本机服务仅供本机客户端访问。请勿公开端口、搭建公网转发或分享带有授权信息的启动链接。
- 接入自定义模型服务前，请核对端点地址和凭据。发送前检查正文、附件、转交对象和工具授权范围。使用测试项目试用新服务。
- 连接错误时请先同步会话并查看上轮执行结果，再决定是否重试。只有主动确认后才应把历史摘录发送给其他 Agent。
- 桌面程序和网页启动器各自维护偏好及草稿。系统账户下的应用存档、原生历史和临时文件应视为私人数据。
- macOS 和 Linux 桌面版优先使用系统密钥存储。没有可用密钥存储时，应用使用权限为 0600 的本机密钥文件。不要将配置目录上传至公共存储。请保留操作系统与 Chromium 的安全保护。

## 报告安全问题

请勿在公开 Issue 或拉取请求中粘贴真实密钥、会话、授权链接、未经处理的日志或可被直接滥用的细节。如果仓库的 Security 页面提供私密报告入口，请通过该入口提交。若未提供，可先在 Issue 中只请求维护者提供私密联系方式。发生密钥泄漏时，请在对应服务商处撤销受影响的密钥。

## Reporting in English

Use private vulnerability reporting on the repository's Security tab if available. Otherwise, open a public issue asking for a private contact channel without disclosing sensitive details. Never post credentials, launch links or personal transcripts.
