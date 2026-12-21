// Sends a repo's factory-wide lessons back to river as a proposal for review.
//
// The retro agent marks a lesson about the factory method itself (prompts, stages, practices) rather than the repo
// with a leading `factory:`. Those lines of .river/factory/learnings.md are the candidates. promote writes them to
// proposals/<date>-<hash>.md on a new branch of the river checkout and commits there, so a person reviews and
// merges them like any other change. With --pr it also pushes the branch and opens a pull request with gh.
//
// river's repo can be public, so a proposal never names the repo or the job a lesson came from, and --pr goes ahead
// only when `confirm` says a person has read the exact text and agreed to publish it.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FACTORY_DIR } from './sync.mjs'
import { readText, sha256 } from './util.mjs'

const MARK = /^-\s+(?<job>\S+)\s+\[(?<category>[a-z-]+)\]\s+factory:\s*(?<lesson>.+)$/

export function candidates(repo, promoted = []) {
  const text = readText(join(repo, FACTORY_DIR, 'learnings.md')) ?? ''
  const done = new Set(promoted)
  return text
    .split('\n')
    .map(line => ({ line, m: MARK.exec(line.trim()) }))
    .filter(({ m }) => m)
    .map(({ line, m }) => ({ ...m.groups, hash: sha256(line.trim()).slice(0, 16) }))
    .filter(c => !done.has(c.hash))
}

export function proposalText(lockVersion, items, date) {
  return [
    '# Proposal',
    '',
    `Date: ${date} · river version: ${lockVersion}`,
    '',
    'Lessons a retrospective marked as being about the factory itself. For each: decide where it belongs',
    '(an agent prompt in core/, the skill, a template, FOUNDATIONS.md) or reject it. Reject any lesson that is not',
    'generic enough for other projects or that mentions a specific one. Delete this file when done.',
    '',
    ...items.map(c => `- [ ] **${c.category}**: ${c.lesson}`),
    '',
  ].join('\n')
}

export function promote(repo, coreDir, lock, { pr = false, dryRun = false, now = new Date(), confirm = () => false } = {}) {
  const items = candidates(repo, lock.promoted)
  if (items.length === 0) return { items, written: undefined }
  const date = now.toISOString().slice(0, 10)
  const id = `${date}-${items[0].hash.slice(0, 6)}`
  const file = `proposals/${id}.md`
  const text = proposalText(lock.version, items, date)
  if (dryRun) return { items, written: file, dryRun: true }

  const git = (...a) => execFileSync('git', ['-C', coreDir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  if (git('status', '--porcelain') !== '') throw new Error(`${coreDir} has uncommitted changes: commit or stash them first`)
  const base = git('rev-parse', '--abbrev-ref', 'HEAD')
  const branch = `proposal/${id}`
  if (pr && !confirm({ text, remote: git('remote', 'get-url', '--push', 'origin') })) return { items, written: undefined, declined: true }
  git('switch', '--quiet', '-c', branch)
  try {
    mkdirSync(join(coreDir, 'proposals'), { recursive: true })
    const path = join(coreDir, file)
    const existing = existsSync(path) ? readText(path) + '\n' : ''
    writeFileSync(path, existing + text)
    git('add', file)
    git('commit', '--quiet', '-m', `docs(proposals): ${items.length} lesson(s)`)
    if (pr) {
      git('push', '--quiet', '-u', 'origin', branch)
      execFileSync('gh', ['pr', 'create', '--fill', '--head', branch], { cwd: coreDir, stdio: 'inherit' })
    }
  } finally {
    git('switch', '--quiet', base)
  }
  return { items, written: file, branch }
}
