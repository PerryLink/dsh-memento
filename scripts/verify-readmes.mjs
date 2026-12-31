// scripts/verify-readmes.mjs — 11-language README consistency gate (CI and local).
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FILES = [
  'README.md',
  'README-en.md',
  'README-zh-TW.md',
  'README-ja.md',
  'README-ko.md',
  'README-hi.md',
  'README-es.md',
  'README-pt.md',
  'README-fr.md',
  'README-de.md',
  'README-ru.md',
]

const INSTALL_CMD = 'dsh plugin --profile web add dsh-memento'
const CONFIG_HEADING_RE = /^##\s+(Configuration|配置|設定|配置說明|設定と構成|설정|कॉन्फ़िगरेशन|Configuración|Configuração|Konfiguration|Конфигурация)(?=\s|$)/iu

/** @param {string} text */
const sectionCountOf = (text) => (text.match(/^## /gmu) ?? []).length

/** @param {string} text */
const configKeysOf = (text) => {
  const lines = text.split(/\r?\n/u)
  const start = lines.findIndex(line => CONFIG_HEADING_RE.test(line))
  if (start === -1) return []
  const end = lines.findIndex((line, index) => index > start && /^##\s+/u.test(line))
  const section = lines.slice(start, end === -1 ? undefined : end)
  const keys = []
  for (const line of section) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').map(cell => cell.trim())
    if (cells.length < 2) continue
    const cell = cells[1]
    if (cell === undefined || !cell.startsWith('`')) continue
    const match = /^`([^`]+)`/u.exec(cell)
    if (match?.[1]) keys.push(match[1])
  }
  return keys
}

const refPath = path.join(ROOT, FILES[0])
if (!existsSync(refPath)) {
  console.error('README.md is missing')
  process.exit(1)
}
const refText = readFileSync(refPath, 'utf8')
const refSections = sectionCountOf(refText)
const refKeys = configKeysOf(refText)

let failed = 0
for (const file of FILES) {
  const filePath = path.join(ROOT, file)
  if (!existsSync(filePath)) {
    console.log(`MISSING  ${file}`)
    failed += 1
    continue
  }
  const text = readFileSync(filePath, 'utf8')
  const sections = sectionCountOf(text)
  const keys = configKeysOf(text)
  const missingSwitchers = FILES.filter(other => other !== file && !text.includes(`(${other})`))
  const keysMatch = keys.length === refKeys.length && keys.every((k, idx) => k === refKeys[idx])
  const checks = [
    ['title', text.includes('# dsh-memento')],
    ['6 sections', sections === 6 && sections === refSections],
    ['11-lang switcher', missingSwitchers.length === 0],
    ['install cmd', text.includes(INSTALL_CMD)],
    ['db path', text.includes('$DSH_HOME/dsh-memento/memory.db')],
    ['license link', text.includes('[Apache License 2.0](LICENSE)')],
    ['memory_recall token', text.includes('`memory_recall`')],
    ['writePolicy token', text.includes('`writePolicy`')],
    ['language token', text.includes('`language`')],
    ['config keys', keysMatch && keys.length > 0],
    ['trailing newline', text.endsWith('\n') && !text.endsWith('\n\n')],
  ]
  const bad = checks.filter(([, ok]) => !ok).map(([name]) => name)
  if (bad.length === 0) {
    console.log(`OK       ${file} (${sections} sections, ${keys.length} config keys)`)
  } else {
    console.log(`FAIL     ${file}: ${bad.join(', ')}`)
    failed += 1
  }
}

console.log(failed === 0 ? `ALL PASS (${FILES.length} READMEs, ${refSections} sections, ${refKeys.length} config keys)` : `${failed} file(s) failed`)
process.exit(failed === 0 ? 0 : 1)
