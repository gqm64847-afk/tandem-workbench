# Third-party notices

The [MIT license](LICENSE) in this repository covers the original Tandem code. Other projects retain their own licenses. The source tree uses npm dependencies pinned in [package-lock.json](package-lock.json).

| Component | Purpose | License listed in the lockfile |
| --- | --- | --- |
| React, React DOM | Interface and rendering | MIT |
| react-markdown, remark-gfm, rehype-highlight | Markdown rendering and syntax highlighting | MIT |
| Phosphor Icons, Lobe Icons | Interface and provider icons | MIT |
| xterm.js, addon-fit, node-pty | Local terminal and pseudoterminal | MIT |
| IBM Plex Sans, JetBrains Mono via Fontsource | Interface and code fonts | OFL-1.1 |

The Windows packaging scripts assemble installed dependency notices using [desktop/notices.mjs](desktop/notices.mjs). The portable builds include a Node.js runtime and its corresponding license, the node-pty license and the frontend notices. The desktop build also carries the license and notice from the Microsoft WebView2 SDK. [Node.js 26.5.1 notices](desktop/node-v26.5.1-LICENSE.txt) are included for matching builds.

Names and logos of third-party products identify the supported clients and services. They belong to their respective owners. This independent project does not claim their endorsement. Users install their own agent clients and configure their own service access.
