import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'

export const sha256 = text => createHash('sha256').update(text).digest('hex')

export function readText(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

export function readJson(path) {
  const text = readText(path)
  return text === undefined ? undefined : JSON.parse(text)
}

// Every file under dir, as posix paths relative to dir, sorted.
export function walk(dir) {
  if (!existsSync(dir)) return []
  const out = []
  const visit = d => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) out.push(relative(dir, full).split(sep).join('/'))
    }
  }
  visit(dir)
  return out.sort()
}

// The first symlink on the way from root down to path (path itself included), or undefined. Writing through a
// symlink would change files outside the folder the lock describes, so sync refuses it.
export function symlinkOnPath(root, rel) {
  let p = join(root, rel)
  const stops = []
  while (p.length > root.length) {
    stops.push(p)
    p = dirname(p)
  }
  for (const s of stops.reverse()) {
    try {
      if (lstatSync(s).isSymbolicLink()) return relative(root, s).split(sep).join('/')
    } catch {
      return undefined
    }
  }
  return undefined
}

// Markdown with YAML frontmatter, split into top-level entries. Each entry keeps its raw lines (the key line and the
// indented lines under it), so nested values such as OpenCode `permissions` survive a merge byte for byte.
export function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  if (!m) return { entries: [], body: text, hasFrontmatter: false }
  const entries = []
  for (const line of m[1].split(/\r?\n/)) {
    const key = /^([A-Za-z0-9_-]+):/.exec(line)
    if (key) entries.push({ key: key[1], lines: [line] })
    else if (entries.length > 0) entries[entries.length - 1].lines.push(line)
    else entries.push({ key: undefined, lines: [line] })
  }
  return { entries, body: text.slice(m[0].length), hasFrontmatter: true }
}

export function entryValue(entry) {
  if (!entry) return undefined
  return entry.lines[0].replace(/^[^:]+:\s*/, '').replace(/^['"]|['"]$/g, '').trim()
}

export function renderFrontmatter(entries, body) {
  if (entries.length === 0) return body
  return `---\n${entries.flatMap(e => e.lines).join('\n')}\n---\n${body}`
}
