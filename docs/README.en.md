# Tandem

[中文](../README.md) · [Build instructions in Chinese](build.md) · [Contributing](../CONTRIBUTING.md) · [MIT license](../LICENSE)

Tandem puts local coding agents in one workspace on macOS, Linux or Windows. Open Codex on the left and Claude Code on the right, review a diff, then send a selected excerpt to another agent. Conversations, drafts, models and reasoning effort stay separate. The interface is in Simplified Chinese.

![Two independent conversations with image previews, file changes and code](images/rich.png)

The screenshot uses synthetic conversations, model names and quota values.

## Downloads

| OS | Tandem 0.8.3 |
| --- | --- |
| macOS 13 or later | [Apple Silicon](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-macOS-arm64.zip) · [Intel](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-macOS-x64.zip) |
| Desktop Linux | [x64](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-Linux-x64.tar.gz) · [ARM64](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-Linux-arm64.tar.gz) |
| Windows x64 | [Desktop](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-0.8.3-Windows-x64.zip) · [Web launcher](https://github.com/gqm64847-afk/tandem-workbench/releases/download/v0.8.3/Tandem-Web-0.8.3-Windows-x64.zip) |

Both Mac ZIPs passed [desktop smoke tests on GitHub-hosted macOS runners](mac-release.md). Physical Mac testing is still pending. The Mac app is ad hoc signed and has no Apple notarization. Your Mac may block the downloaded app. Extract the ZIP with Archive Utility and move Tandem.app to Applications. On desktop Linux, extract the tarball and run `./Tandem/Tandem` as a regular user. Keep Chromium sandboxing enabled. On macOS, use Command for the main shortcuts listed below.

## Run locally

On Windows x64 with Node.js 26 and npm, open PowerShell in the repository root.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run web
```

Open the one-time link printed in the terminal in Edge or Chrome. Keep the link private. The browser edition uses a local server. Keep it bound to the loopback interface. To try the interface with sample conversations, use `npm.cmd run dev`.

Install and sign in to each command-line agent you want to use. Tandem can also connect to a model provider using a compatible Chat Completions, Responses or Anthropic Messages endpoint. No account or API key is bundled. Availability of models, tools, quota information and native history varies by client.

## Everyday shortcuts

| Shortcut | Action |
| --- | --- |
| Ctrl + K | Find a conversation across projects and jump to the matching message |
| Ctrl + F | Search the active conversation |
| Ctrl + , | Open settings |
| Ctrl + Shift + L | Toggle split view |
| Alt + 1 or Alt + 2 | Focus a pane |

Drop files onto the intended pane. Use `/` to browse commands, `$` for skills and `@` to prepare a handoff. Review the recipients and selected text before sending. If a request loses its acknowledgement, check the synced conversation before retrying.

## macOS and Linux builds

Use Python 3.10+, Node.js 26 and npm. Run `npm ci --ignore-scripts` and `npm run build`. Build for your target with `python3 portable/build.py darwin-arm64`, `darwin-x64`, `linux-x64` or `linux-arm64`. Check the archive with `python3 tests/portable_archives.py` followed by the same target. On a matching desktop run the packaged executable with `--tandem-self-test` to exercise the native terminal, isolated renderer and draft round-trip. macOS builds use the system codesign tool on a Mac.

## Windows builds

The native desktop app uses Edge WebView2. The tray launcher opens your default browser. Both bundle the Node runtime during packaging. For the desktop build, extract Microsoft.Web.WebView2 1.0.2903.40 from NuGet into `.tmp/webview` or specify `-WebViewSdk`. Use Node.js 26.5.1 x64 to match the included Node license.

```powershell
npm.cmd test
powershell.exe -NoProfile -File .\desktop\build.ps1
powershell.exe -NoProfile -File .\web\build.ps1
```

Build products go in `release/`. Run `desktop/package.ps1` or `web/package.ps1` to make a portable ZIP. Keep the full folder together when distributing a build.

Tandem reads local agent history. Your selected model providers can receive messages and attachments. Read the [security notes](../SECURITY.md) before connecting a project. [Third-party notices](../THIRD_PARTY_NOTICES.md) cover dependencies and product names.
