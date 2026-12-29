// Collect notices for the distribution without shipping node_modules.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const {packages}=JSON.parse(readFileSync(path.join(root,'package-lock.json'),'utf8'))
const lines = ['Tandem · Frontend dependencies', 'Product names and logos identify their respective services.']
for (const [dir, entry] of Object.entries(packages)) {
  if (!dir || entry.dev || entry.optional) continue
  const dest=path.join(root,dir)
  const meta=JSON.parse(readFileSync(path.join(dest,'package.json'),'utf8'))
  const who=typeof meta.author==='string'?meta.author:meta.author?.name||''
  lines.push('', '————————', meta.name+' '+meta.version+' · '+(meta.license||entry.license||''), who)
  const names=readdirSync(dest).filter(name=>/^(licen[cs]e|copying|notice)(\.(md|txt))?$/i.test(name))
  if (!names.length && meta.license==='MIT') {
    lines.push('Copyright (c) '+(who||meta.name+' contributors'))
    lines.push(readFileSync(path.join(root,'node_modules','react','LICENSE'),'utf8').split('Permission is hereby').map((s,i)=>i?'Permission is hereby'+s:'').join(''))
  }
  for(const file of names)lines.push(readFileSync(path.join(dest,file),'utf8').trim())
}
writeFileSync(process.argv[2],lines.join('\n'))
