import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  base: './',
  plugins: [
    react(),
    viteSingleFile(),
    {
      name: 'standalone-credits',
      apply: 'build',
      transformIndexHtml(html) {
        const license = (pkg: string) =>
          readFileSync('node_modules/' + pkg + '/LICENSE', 'utf8')
        const notices = [
          'React, React DOM & Scheduler\n' + license('react'),
          'Codex & Claude icons from Lobe Icons (Copyright (c) LobeHub) and Phosphor Icons\n' +
            license('@phosphor-icons/react'),
          'IBM Plex Sans\n' + license('@fontsource/ibm-plex-sans'),
          'JetBrains Mono\n' + license('@fontsource/jetbrains-mono'),
        ]
        return html.replace('</body>', '<!--\n' + notices.join('\n\n') + '\n-->\n</body>')
      },
    },
  ],
})
