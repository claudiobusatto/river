// Installs a resolved river version into a repo and records it in the lock.
//
// The repo owns:      .river/factory/ (constitution, factory.yaml, learnings, backlog, jobs), .river/overrides/
// river owns:  every file listed in .river/lock.json (.claude/agents/<core>.md, .claude/skills/factory/,
//                     .opencode/...). A managed file edited by hand is a conflict: sync never overwrites it silently.
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { compose } from './compose.mjs'
import { readJson, readText, sha256, symlinkOnPath } from './util.mjs'

export const LOCK = '.river/lock.json'
// This machine's own settings, ignored by git: { "source": "<path of the river checkout>" }. It wins over the lock.
export const LOCAL = '.river/local.json'
export const FACTORY_DIR = '.river/factory'
export const ADOPTED = '.river/overrides/.adopted'
const SCAFFOLD = ['constitution.md', 'learnings.md', 'backlog.md']

export const readLock = repo => readJson(join(repo, LOCK))

export function writeLock(repo, lock) {
  mkdirSync(dirname(join(repo, LOCK)), { recursive: true })
  const files = Object.fromEntries(Object.entries(lock.files).sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(join(repo, LOCK), JSON.stringify({ ...lock, files }, null, 2) + '\n')
}

// Remembers a river checkout on this machine, or forgets it when source is undefined.
export function writeLocal(repo, source) {
  if (source === undefined) return rmSync(join(repo, LOCAL), { force: true })
  mkdirSync(dirname(join(repo, LOCAL)), { recursive: true })
  writeFileSync(join(repo, LOCAL), JSON.stringify({ source }, null, 2) + '\n')
}

// What sync would do, without touching the repo.
export function planSync(coreDir, repo, harnesses, oldLock) {
  const composed = compose(coreDir, repo, harnesses)
  const old = oldLock?.files ?? {}
  const writes = []
  const removes = []
  const conflicts = []
  const unchanged = []

  for (const [path, { text, from }] of composed) {
    const link = symlinkOnPath(repo, path)
    if (link) {
      conflicts.push({ path, reason: `${link} is a symlink; replace it with a real folder first` })
      continue
    }
    const current = readText(join(repo, path))
    const hash = sha256(text)
    if (current === undefined) writes.push({ path, text, hash, from, kind: 'add' })
    else if (current === text) unchanged.push({ path, hash })
    else if (old[path] && sha256(current) === old[path]) writes.push({ path, text, hash, from, kind: 'update' })
    else conflicts.push({ path, text, hash, from, reason: old[path] ? 'edited by hand since the last sync' : 'an unmanaged file is in the way' })
  }
  for (const [path, hash] of Object.entries(old)) {
    if (composed.has(path)) continue
    const current = readText(join(repo, path))
    if (current === undefined) continue
    if (sha256(current) === hash) removes.push({ path })
    else conflicts.push({ path, remove: true, reason: 'no longer in river, and edited by hand' })
  }
  return { writes, removes, conflicts, unchanged }
}

// Applies a plan. With adopt, every conflicting file is copied to .river/overrides/.adopted/<path> first, then replaced.
export function applySync(repo, plan, { adopt = false } = {}) {
  const blocking = plan.conflicts.filter(c => !adopt || c.reason.includes('symlink'))
  if (blocking.length > 0) return { ok: false, blocking }
  const adopted = []
  for (const c of plan.conflicts) {
    const backup = join(repo, ADOPTED, c.path)
    mkdirSync(dirname(backup), { recursive: true })
    copyFileSync(join(repo, c.path), backup)
    adopted.push(`${ADOPTED}/${c.path}`)
    if (c.remove) rmSync(join(repo, c.path))
    else plan.writes.push({ ...c, kind: 'adopt' })
  }
  for (const w of plan.writes) {
    mkdirSync(dirname(join(repo, w.path)), { recursive: true })
    writeFileSync(join(repo, w.path), w.text)
  }
  for (const r of plan.removes) rmSync(join(repo, r.path))
  const files = Object.fromEntries([...plan.unchanged, ...plan.writes].map(f => [f.path, f.hash]))
  return { ok: true, files, adopted }
}

// First-time files of the repo. Never overwrites: these belong to the repo from the moment they exist.
export function scaffold(coreDir, repo, name = basename(repo)) {
  const created = []
  for (const file of SCAFFOLD) {
    const target = join(repo, FACTORY_DIR, file)
    if (existsSync(target)) continue
    const text = readText(join(coreDir, 'templates', file))
    if (text === undefined) continue
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, text.replaceAll('{{name}}', name))
    created.push(`${FACTORY_DIR}/${file}`)
  }
  return created
}

// What never belongs in git: job worktrees, the session lock, external agents' logs and this machine's settings.
export const GITIGNORE_LINES = ['.worktrees/', `${FACTORY_DIR}/.lock`, `${FACTORY_DIR}/jobs/*/logs/`, LOCAL]

// Adds the missing GITIGNORE_LINES to the repo's .gitignore (creating it), under one comment. Returns the lines added.
export function ensureGitignore(repo) {
  const file = join(repo, '.gitignore')
  const text = readText(file) ?? ''
  const have = new Set(text.split(/\r?\n/).map(l => l.trim()))
  const missing = GITIGNORE_LINES.filter(l => !have.has(l) && !have.has(`/${l}`))
  if (missing.length === 0) return []
  const sep = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n'
  writeFileSync(file, `${text}${sep}# Factory: job worktrees, session lock, external agent logs, local settings (river)\n${missing.join('\n')}\n`)
  return missing
}

// Points the engine at .river/factory: the skill script and the VSCode extension read `factory.factoryDir` from
// .vscode/settings.json. Returns a note, or undefined.
export function pointLayout(repo) {
  const file = join(repo, '.vscode', 'settings.json')
  const text = readText(file)
  if (text === undefined) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ 'factory.factoryDir': FACTORY_DIR }, null, 2) + '\n')
    return 'created .vscode/settings.json with factory.factoryDir'
  }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    if (text.includes(`"factory.factoryDir": "${FACTORY_DIR}"`)) return undefined
    return `.vscode/settings.json is not plain JSON: add "factory.factoryDir": "${FACTORY_DIR}" by hand`
  }
  const current = data['factory.factoryDir'] ?? data.factory?.factoryDir
  if (current === FACTORY_DIR) return undefined
  if (current !== undefined) return `.vscode/settings.json sets factory.factoryDir to "${current}", not "${FACTORY_DIR}": left as is`
  data['factory.factoryDir'] = FACTORY_DIR
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
  return 'added factory.factoryDir to .vscode/settings.json'
}
