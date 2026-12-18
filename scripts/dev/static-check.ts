// 轻量静态检查门禁（零额外二进制依赖）：
// 1) 领域引擎 src/lib/engine/** 禁止直接依赖 Prisma / @/lib/db（保持纯函数确定性边界）
// 2) 生产代码禁止遗留裸 console.log（运维日志请使用 console.warn / console.error）
// 3) 禁止未加说明的 dangerouslySetInnerHTML
// 4) globals.css 行数上限守卫（防止巨石样式表继续膨胀）
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

interface Violation {
  file: string
  line: number
  rule: string
  detail: string
}

function walk(dir: string, exts: RegExp): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      results.push(...walk(full, exts))
    } else if (exts.test(full)) {
      results.push(full)
    }
  }
  return results
}

const violations: Violation[] = []

// 1. 引擎纯度边界检查
for (const file of walk('src/lib/engine', /\.tsx?$/)) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((text, i) => {
    if (/^\s*import\s+(?!type\s).*from\s+['"](?:@\/lib\/db|\.\.?\/db|@prisma\/client)['"]/.test(text)) {
      violations.push({
        file,
        line: i + 1,
        rule: 'engine-purity',
        detail: `引擎模块禁止直接导入数据库/Prisma：${text.trim()}`,
      })
    }
  })
}

// 2 & 3. 生产代码 console.log 与 dangerouslySetInnerHTML 检查
for (const root of ['src/app', 'src/components', 'src/lib']) {
  for (const file of walk(root, /\.tsx?$/)) {
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((text, i) => {
      if (/\bconsole\.log\s*\(/.test(text) && !text.includes('static-check-allow')) {
        violations.push({
          file,
          line: i + 1,
          rule: 'no-console-log',
          detail: text.trim(),
        })
      }
      if (text.includes('dangerouslySetInnerHTML') && !text.includes('static-check-allow')) {
        violations.push({
          file,
          line: i + 1,
          rule: 'no-unsafe-html',
          detail: text.trim(),
        })
      }
    })
  }
}

// 4. globals.css 行数守卫
const globalsLines = readFileSync('src/styles/globals.css', 'utf8').split('\n').length
const MAX_GLOBALS_LINES = 7800
if (globalsLines > MAX_GLOBALS_LINES) {
  violations.push({
    file: 'src/styles/globals.css',
    line: globalsLines,
    rule: 'globals-css-budget',
    detail: `globals.css 当前 ${globalsLines} 行，超过上限 ${MAX_GLOBALS_LINES} 行；请将新样式放入领域样式表或 CSS Module`,
  })
}

if (violations.length > 0) {
  console.error(`静态检查失败，共 ${violations.length} 项违规：`)
  for (const v of violations) {
    console.error(`  [${v.rule}] ${v.file}:${v.line} — ${v.detail}`)
  }
  process.exit(1)
}

console.log(`静态检查通过（globals.css: ${globalsLines}/${MAX_GLOBALS_LINES} 行）。`)
