#!/usr/bin/env node
// river: install, update and check the shared factory in a repo. No dependencies beyond node and git.
import { existsSync, readSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { isatty } from 'node:tty'
import { fileURLToPath } from 'node:url'
import { doctor } from '../lib/doctor.mjs'
import { candidates, promote } from '../lib/promote.mjs'
import { checkout, latestTag, resolveRef, sourceDir } from '../lib/source.mjs'
import { applySync, ensureGitignore, FACTORY_DIR, LOCK, planSync, pointLayout, readLock, scaffold, writeLock } from '../lib/sync.mjs'

const SELF = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const USAGE = `river <command> [repo] [options]

  init     [repo] [--source <path|url>] [--ref <ref>] [--harness claude,opencode] [--adopt] [--dry-run]
           install river into a repo: generated agents and skill, .river/factory/ boilerplate, the lock
  sync     [repo] [--adopt] [--dry-run]     re-apply the locked version (after editing .river/overrides/)
  update   [repo] [--ref <ref>] [--adopt] [--dry-run]
           move to another version (default: the latest vX.Y.Z tag of the source)
  status   [repo]                           version, newer versions, overrides, proposals waiting
  doctor   [repo]                           check the lock, the overrides and the foundations; exit 1 on errors
  promote  [repo] [--pr] [--dry-run]        send "factory:" lessons to river as a proposal branch
           --pr also pushes it and opens a pull request, after a person confirms the text in a terminal

  ref: latest (default) | vX.Y.Z | any git ref | worktree (the source checkout as it is, for development)
  repo defaults to the current folder. --source <path|url> on sync, update, status, doctor and promote points the repo
  at another river checkout (sync and update record it in the lock).`

function parse(argv) {
  const [command, ...rest] = argv
  const opts = { _: [] }
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (!a.startsWith('--')) opts._.push(a)
    else if (['--source', '--ref', '--harness'].includes(a)) opts[a.slice(2)] = rest[++i]
    else opts[a.slice(2)] = true
  }
  return { command, opts, repo: resolve(opts._[0] ?? '.') }
}

function report(plan, dryRun) {
  const verb = dryRun ? 'would ' : ''
  for (const w of plan.writes) console.log(`  ${verb}${w.kind} ${w.path}${w.from.length > 1 ? `  (${w.from.slice(1).join(', ')})` : ''}`)
  for (const r of plan.removes) console.log(`  ${verb}remove ${r.path}`)
  for (const c of plan.conflicts) console.log(`  conflict ${c.path}: ${c.reason}`)
  console.log(`  ${plan.unchanged.length} unchanged`)
}

// Shared by init, sync and update: fetch the version, compose, apply, write the lock.
function install(repo, { source, ref, harnesses, adopt, dryRun, previous, first }) {
  const dir = sourceDir(source)
  const resolved = resolveRef(dir, ref)
  const co = checkout(dir, resolved)
  try {
    const plan = planSync(co.dir, repo, harnesses, previous)
    console.log(`river ${resolved.version} -> ${repo}`)
    report(plan, dryRun)
    if (dryRun) return 0
    const result = applySync(repo, plan, { adopt })
    if (!result.ok) {
      console.error('\nStopped, nothing written. Move hand edits into .river/overrides/agents/<name>.md, or pass --adopt')
      console.error(`to back them up under .river/overrides/.adopted/ and replace them. Symlinks must be removed by hand.`)
      return 1
    }
    for (const a of result.adopted) console.log(`  backed up ${a}`)
    writeLock(repo, {
      schema: 1,
      name: previous?.name ?? basename(repo),
      source: existsSync(source) ? resolve(source) : source,
      ref: resolved.ref,
      version: resolved.version,
      commit: resolved.commit ?? null,
      harnesses,
      files: result.files,
      promoted: previous?.promoted ?? [],
    })
    console.log(`  wrote ${LOCK}`)
    if (first) {
      for (const f of scaffold(co.dir, repo)) console.log(`  created ${f}`)
      const note = pointLayout(repo)
      if (note) console.log(`  ${note}`)
      const ignored = ensureGitignore(repo)
      if (ignored.length > 0) console.log(`  added to .gitignore: ${ignored.join(', ')}`)
      if (!existsSync(resolve(repo, FACTORY_DIR, 'factory.yaml'))) console.log('\nNext: run /factory onboard in the repo to write .river/factory/factory.yaml.')
    }
    return 0
  } finally {
    co.cleanup()
  }
}

// The ref that reproduces a lock: its tag or the worktree as named, any other ref by its recorded commit.
const lockedRef = lock => (/^v\d+\.\d+\.\d+$/.test(lock.ref) || lock.ref === 'worktree' ? lock.ref : (lock.commit ?? lock.ref))

// The repo's lock. --source replaces the recorded source (a moved checkout, or a git URL); sync and update save it.
function needLock(repo, opts = {}) {
  const lock = readLock(repo)
  if (!lock) throw new Error(`${repo} has no ${LOCK}: run river init first`)
  if (opts.source === undefined) return lock
  return { ...lock, source: existsSync(opts.source) ? resolve(opts.source) : opts.source }
}

// Shows what --pr is about to publish and asks a person. There is no flag to skip it, and no terminal means no.
function confirmPublish({ text, remote }) {
  console.log(`\n${text}`)
  console.log(`This will be pushed to ${remote} and opened as a pull request. If that repo is public, anyone can read it,`)
  console.log('and deleting it later may not remove every copy. Lessons must be generic: no project, company or person')
  console.log('names, business domain, file paths, code, job ids, URLs or spec details.\n')
  if (!isatty(0)) throw new Error('promote --pr needs a person to confirm in a terminal; nothing was written or pushed')
  process.stdout.write('Type "publish" to continue: ')
  const buffer = Buffer.alloc(256)
  return buffer.toString('utf8', 0, readSync(0, buffer)).trim() === 'publish'
}

function main(argv) {
  const { command, opts, repo } = parse(argv)
  const common = { adopt: !!opts.adopt, dryRun: !!opts['dry-run'] }
  switch (command) {
    case 'init': {
      const previous = readLock(repo)
      if (previous) throw new Error(`${repo} already has ${LOCK} (${previous.version}): use sync or update`)
      const harnesses = (opts.harness ?? 'claude,opencode').split(',').map(s => s.trim()).filter(Boolean)
      return install(repo, { ...common, source: opts.source ?? SELF, ref: opts.ref ?? 'latest', harnesses, first: true })
    }
    case 'sync': {
      const lock = needLock(repo, opts)
      const ref = lockedRef(lock)
      return install(repo, { ...common, source: lock.source, ref, harnesses: lock.harnesses, previous: lock })
    }
    case 'update': {
      const lock = needLock(repo, opts)
      return install(repo, { ...common, source: lock.source, ref: opts.ref ?? 'latest', harnesses: lock.harnesses, previous: lock })
    }
    case 'status': {
      const lock = needLock(repo, opts)
      console.log(`version   ${lock.version}${lock.commit ? ` (${lock.commit.slice(0, 7)})` : ''}`)
      console.log(`source    ${lock.source}`)
      console.log(`harnesses ${lock.harnesses.join(', ')}`)
      try {
        const latest = latestTag(sourceDir(lock.source, { fetch: true }))
        console.log(`latest    ${latest ?? 'no tags'}${latest && latest !== lock.version ? '  <- river update' : ''}`)
      } catch (e) {
        console.log(`latest    unknown (${e.message})`)
      }
      const overridden = Object.keys(lock.files).length
      console.log(`managed   ${overridden} files`)
      const waiting = candidates(repo, lock.promoted)
      console.log(`proposals ${waiting.length} "factory:" lesson(s) not yet promoted${waiting.length ? '  <- river promote' : ''}`)
      return 0
    }
    case 'doctor': {
      const lock = needLock(repo, opts)
      let co
      try {
        const dir = sourceDir(lock.source, { fetch: false })
        co = checkout(dir, resolveRef(dir, lockedRef(lock)))
      } catch {
        co = undefined
      }
      try {
        const { errors, warnings } = doctor(repo, { coreDir: co?.dir })
        for (const w of warnings) console.log(`warning: ${w}`)
        for (const e of errors) console.log(`error: ${e}`)
        if (errors.length === 0) console.log('ok: lock, overrides and foundations hold')
        return errors.length > 0 ? 1 : 0
      } finally {
        co?.cleanup()
      }
    }
    case 'promote': {
      const lock = needLock(repo, opts)
      if (!existsSync(lock.source)) throw new Error('promote needs a local river checkout as the source')
      const result = promote(repo, lock.source, lock, { pr: !!opts.pr, dryRun: common.dryRun, confirm: confirmPublish })
      if (result.items.length === 0) {
        console.log('nothing to promote: no new lines with "factory:" in .river/factory/learnings.md')
        return 0
      }
      for (const c of result.items) console.log(`  ${c.job} [${c.category}] ${c.lesson}`)
      if (result.dryRun) {
        console.log(`would write ${result.written} in ${lock.source}`)
        return 0
      }
      if (result.declined) {
        console.log('not confirmed: nothing was written or pushed')
        return 1
      }
      writeLock(repo, { ...lock, promoted: [...lock.promoted, ...result.items.map(c => c.hash)] })
      console.log(`wrote ${result.written} on branch ${result.branch} of ${lock.source}`)
      return 0
    }
    default:
      console.log(USAGE)
      return command && !['help', '--help', '-h'].includes(command) ? 1 : 0
  }
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (e) {
  console.error(`river: ${e.message}`)
  process.exitCode = 1
}
