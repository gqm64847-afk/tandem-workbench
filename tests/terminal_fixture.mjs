import { createInterface } from 'node:readline'
const provider = process.argv[2]
console.log('Tandem   /   ' + provider + '    •    交互终端')
console.log('\x1b[32m✓\x1b[0m   已连接本机测试会话')
console.log('输入 / 查看命令')
for await (const line of createInterface({ input: process.stdin, terminal: false })) {
  if (line.trim() === 'exit') process.exit(0)
  if (line.trim() === 'size') console.log('size-' + process.stdout.columns + 'x' + process.stdout.rows)
  else console.log('echo-' + provider + '-' + line.trim())
}
