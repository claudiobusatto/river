// Checks a repo against its lock and against the foundations (FOUNDATIONS.md) that no repo may change.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { compose } from './compose.mjs'
import { FACTORY_DIR, LOCK, readLock } from './sync.mjs'
import { readText, sha256 } from './util.mjs'

const BUILT_IN_KINDS = {
  planner: 'planner',
  triager: 'triager',
  'spec-writer': 'spec-writer',
  builder: 'builder',
  estimator: 'estimator',
  verifier: 'verifier',
  approver: 'approver',
  retro: 'retro',
  scorer: 'scorer',
}

export function kindOf(worker, workers = {}) {
  if (workers[worker]?.kind) return workers[worker].kind
  if (BUILT_IN_KINDS[worker]) return BUILT_IN_KINDS[worker]
  if (worker.endsWith('-reviewer')) return 'reviewer'
  return undefined
}

const targets = next => (typeof next === 'string' ? [next] : next && typeof next === 'object' ? Object.values(next) : [])

// Walks every path of a stage plan (the JSON of `factory.cjs plan`) and reports foundation breaks:
//   F1 a build stage is reachable before any spec stage
//   F2 land is reachable with no review stage after the last build
//   F3 land is reachable with no approver stage after the last build
export function checkStages(plan) {
  const stages = plan?.stages ?? {}
  const names = Object.keys(stages)
  if (names.length === 0) return []
  const start = plan.start ?? (stages.triage ? 'triage' : names[0])
  const problems = new Map()
  const seen = new Set()
  const queue = [{ stage: start, spec: false, reviewed: false, approved: false }]
  while (queue.length > 0) {
    let { stage, spec, reviewed, approved } = queue.shift()
    const key = `${stage}|${spec}|${reviewed}|${approved}`
    if (seen.has(key)) continue
    seen.add(key)
    if (stage === 'land') {
      if (!reviewed) problems.set('F2', 'F2: a job can land with no review after its last build')
      if (!approved) problems.set('F3', 'F3: a job can land with no approver decision after its last build')
      continue
    }
    if (stage === 'human' || !stages[stage]) continue
    const s = stages[stage]
    const kinds = [s.worker, ...(s.workers ?? [])].filter(Boolean).map(w => kindOf(w, plan.workers))
    if (kinds.includes('builder')) {
      if (!spec) problems.set('F1', `F1: stage "${stage}" builds before any spec stage`)
      reviewed = false
      approved = false
    }
    if (kinds.includes('spec-writer')) spec = true
    if (kinds.includes('reviewer')) reviewed = true
    if (kinds.includes('approver')) approved = true
    for (const t of targets(s.next)) queue.push({ stage: t, spec, reviewed, approved })
  }
  return [...problems.values()]
}

function enginePlan(repo, harnesses) {
  for (const h of harnesses) {
    const script = join(repo, h === 'claude' ? '.claude' : '.opencode', 'skills/factory/scripts/factory.cjs')
    if (!existsSync(script)) continue
    try {
      return { plan: JSON.parse(execFileSync('node', [script, 'plan', repo], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) }
    } catch (e) {
      const first = String(e.stderr ?? e.message).split('\n').find(l => l.trim() && !l.startsWith('note: '))
      return { error: first ?? 'factory.cjs plan failed' }
    }
  }
  return { error: 'no factory.cjs installed' }
}

// Returns { errors, warnings }. Errors break a foundation or the lock; warnings are worth a look.
export function doctor(repo, { coreDir } = {}) {
  const errors = []
  const warnings = []
  const lock = readLock(repo)
  if (!lock) return { errors: [`no ${LOCK}: run river init`], warnings }

  for (const [path, hash] of Object.entries(lock.files)) {
    const text = readText(join(repo, path))
    if (text === undefined) errors.push(`${path}: managed file is missing (run river sync)`)
    else if (sha256(text) !== hash) {
      errors.push(`${path}: edited by hand; move the change to .river/overrides/ and run river sync`)
    }
  }

  if (coreDir) {
    try {
      const composed = compose(coreDir, repo, lock.harnesses)
      const stale = [...composed.keys()].filter(p => lock.files[p] === undefined || composed.get(p) && sha256(composed.get(p).text) !== lock.files[p])
      if (stale.length > 0) warnings.push(`${stale.length} file(s) differ from overrides + ${lock.version}: run river sync`)
    } catch (e) {
      errors.push(e.message)
    }
  }

  if (!existsSync(join(repo, FACTORY_DIR))) warnings.push(`${FACTORY_DIR}/ is missing: run river init`)
  if (existsSync(join(repo, 'factory')) && existsSync(join(repo, FACTORY_DIR))) {
    warnings.push('both factory/ and .river/factory/ exist: .river/factory wins; move or remove factory/')
  }

  if (existsSync(join(repo, FACTORY_DIR, 'factory.yaml'))) {
    const { plan, error } = enginePlan(repo, lock.harnesses)
    if (error) errors.push(`factory.yaml: ${error}`)
    else errors.push(...checkStages(plan))
  } else {
    warnings.push(`${FACTORY_DIR}/factory.yaml is missing: run /factory onboard`)
  }
  return { errors, warnings }
}
