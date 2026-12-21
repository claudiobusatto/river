// The disk side of the factory layout: reads `.vscode/settings.json` and environment variables and resolves them.
// Node only (fs), so the pure rules in src/layout.ts stay usable in webviews.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { envConfig, resolveLayout, type LayoutConfig, type LayoutResult } from './layout'

// JSON with comments and trailing commas, as VSCode settings files use. Strings are kept as they are.
function stripJsonc(text: string): string {
  let out = ''
  let i = 0
  let inString = false
  while (i < text.length) {
    const c = text[i]!
    if (inString) {
      out += c
      if (c === '\\' && i + 1 < text.length) {
        out += text[i + 1]
        i += 2
        continue
      }
      if (c === '"') inString = false
      i++
      continue
    }
    if (c === '"') {
      inString = true
      out += c
      i++
      continue
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 2
      continue
    }
    out += c
    i++
  }
  let clean = ''
  inString = false
  for (let j = 0; j < out.length; j++) {
    const c = out[j]!
    if (inString) {
      clean += c
      if (c === '\\' && j + 1 < out.length) {
        clean += out[j + 1]
        j++
        continue
      }
      if (c === '"') inString = false
      continue
    }
    if (c === '"') {
      inString = true
      clean += c
      continue
    }
    if (c === ',') {
      let k = j + 1
      while (k < out.length && /\s/.test(out[k]!)) k++
      if (out[k] === ']' || out[k] === '}') continue
    }
    clean += c
  }
  return clean
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// The `factory.factoryDir` and `factory.paths` values of the repo's `.vscode/settings.json`, if the file has any.
export function workspaceConfig(root: string): LayoutConfig {
  let text: string
  try {
    text = readFileSync(join(root, '.vscode', 'settings.json'), 'utf8')
  } catch {
    return {}
  }
  let data: unknown
  try {
    data = JSON.parse(stripJsonc(text))
  } catch {
    return {}
  }
  if (!isRecord(data)) return {}
  const nested = isRecord(data.factory) ? data.factory : undefined
  const dir = data['factory.factoryDir'] ?? nested?.factoryDir
  const paths = data['factory.paths'] ?? nested?.paths
  return {
    ...(dir !== undefined ? { dir } : {}),
    ...(paths !== undefined ? { paths } : {}),
  }
}

// The layout for a repo the skill script runs in: an environment variable wins over `.vscode/settings.json`.
export function layoutAt(root: string, env: Record<string, string | undefined> = {}): LayoutResult {
  const file = workspaceConfig(root)
  const fromEnv = envConfig(env)
  const config: LayoutConfig = {
    ...(fromEnv.dir !== undefined ? { dir: fromEnv.dir } : file.dir !== undefined ? { dir: file.dir } : {}),
    ...(fromEnv.paths !== undefined ? { paths: fromEnv.paths } : file.paths !== undefined ? { paths: file.paths } : {}),
  }
  return resolveLayout(config)
}
