// Where a version of river comes from: a local checkout or a git URL, and a ref inside it.
// The lock is committed, so it records only a URL. A path on this machine goes to .river/local.json, which git ignores.
//   ref "latest"   the highest vX.Y.Z tag (the default)
//   ref "vX.Y.Z"   that tag; any other git ref also works and is recorded by commit
//   ref "worktree" the checkout's files as they are now, uncommitted edits included (local development only)
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readJson, sha256 } from './util.mjs'

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const isUrl = s => /^(https?:\/\/|git@|ssh:\/\/|file:\/\/)/.test(s)

// A source that means something only on this machine.
export const isLocal = s => !isUrl(s) || s.startsWith('file://')

// A git URL that is safe to commit: https instead of GitHub's ssh forms, and no user name, password or token.
// undefined when it is not a remote URL.
export function publicUrl(url) {
  if (!url || isLocal(url)) return undefined
  const ssh = /^(?:ssh:\/\/)?git@github\.com[:/](.+)$/.exec(url)
  if (ssh) return `https://github.com/${ssh[1]}`
  if (!/^https?:/.test(url)) return url
  const u = new URL(url)
  u.username = ''
  u.password = ''
  return u.href
}

// What the lock records for a source: its own URL, or for a local checkout the URL of its origin.
export function publicSource(source) {
  if (!isLocal(source)) return publicUrl(source)
  if (isUrl(source)) return undefined
  try {
    return publicUrl(git(resolve(source), 'remote', 'get-url', 'origin'))
  } catch {
    return undefined
  }
}

// A local git directory for the source: the path itself, or a bare clone cached under ~/.cache/river.
export function sourceDir(source, { fetch = true } = {}) {
  if (!source) throw new Error('this repo records no river URL: pass --source <path or URL of river>')
  if (!isUrl(source)) {
    const dir = resolve(source)
    if (!existsSync(join(dir, 'core'))) throw new Error(`${dir} is not a river checkout (no core/ folder)`)
    return dir
  }
  const cache = join(process.env.RIVER_CACHE ?? join(homedir(), '.cache', 'river'), sha256(source).slice(0, 16))
  if (!existsSync(cache)) {
    mkdirSync(cache, { recursive: true })
    execFileSync('git', ['clone', '--bare', '--quiet', source, cache], { stdio: 'inherit' })
  } else if (fetch) {
    git(cache, 'fetch', '--quiet', '--tags', '--force', 'origin', '+refs/heads/*:refs/heads/*')
  }
  return cache
}

const semver = t => /^v(\d+)\.(\d+)\.(\d+)$/.exec(t)?.slice(1).map(Number)

export function tags(dir) {
  let out = ''
  try {
    out = git(dir, 'tag', '--list', 'v*')
  } catch {
    return []
  }
  return out
    .split('\n')
    .filter(t => semver(t))
    .sort((a, b) => {
      const [x, y] = [semver(a), semver(b)]
      return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
    })
}

export function latestTag(dir) {
  const all = tags(dir)
  return all[all.length - 1]
}

// Resolve a ref to { ref, version, commit }. version is the tag name, the package version for a worktree, or the
// short commit for any other ref.
export function resolveRef(dir, ref = 'latest') {
  if (ref === 'worktree') {
    if (!existsSync(join(dir, 'core'))) throw new Error('ref "worktree" needs a local checkout, not a URL')
    const pkg = readJson(join(dir, 'package.json')) ?? {}
    let commit
    try {
      commit = git(dir, 'rev-parse', 'HEAD')
    } catch {
      commit = undefined
    }
    return { ref, version: `${pkg.version ?? '0.0.0'}+worktree`, commit }
  }
  if (ref === 'latest') {
    const tag = latestTag(dir)
    if (!tag) throw new Error(`no vX.Y.Z tag in ${dir}: tag a release, or pass --ref worktree for local development`)
    ref = tag
  }
  const commit = git(dir, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)
  return { ref, version: semver(ref) ? ref : commit.slice(0, 7), commit }
}

// A folder holding core/ and templates/ of the resolved ref. Call cleanup() when done.
export function checkout(dir, resolved) {
  if (resolved.ref === 'worktree') return { dir, cleanup() {} }
  const tmp = mkdtempSync(join(tmpdir(), 'river-'))
  const tar = execFileSync('git', ['-C', dir, 'archive', '--format=tar', resolved.commit, 'core', 'templates', 'FOUNDATIONS.md'], {
    maxBuffer: 256 * 1024 * 1024,
  })
  execFileSync('tar', ['-x', '-C', tmp], { input: tar })
  return { dir: tmp, cleanup: () => rmSync(tmp, { recursive: true, force: true }) }
}
