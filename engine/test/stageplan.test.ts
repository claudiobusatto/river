// Factory job 048-job-stage-plan: the built-in stage plan, the `next` function that routes it, and the checks of a saved
// plan. Pure: no disk, no script.
import { describe, expect, test } from 'bun:test'
import {
  HUMAN_REASONS,
  REASONS,
  builtinStages,
  nextStep,
  parsePlan,
  planFromFactory,
  planFromSettings,
  type PlanStage,
  type PlanWorker,
  type StagePlan,
} from '../src/stageplan'
import { BUILTIN_REVIEWERS } from '../src/workers'

const plan = planFromSettings({})
const custom = planFromFactory({
  reviewers: ['security-reviewer', 'a11y'],
  workers: { a11y: { kind: 'reviewer', prompt: 'Check a11y.' } },
  model: 'opus',
})

const counters = { round: 1, reworksLeft: 2, checkFixes: 0 }
const allReviews = { security: 'PASS', ux: 'PASS', ui: 'PASS', code: 'PASS' }
const approveFacts = {
  stage: 'approve',
  ...counters,
  decision: 'APPROVE',
  testsChanges: false,
  conflictRework: false,
  autonomy: 3,
  guardedPaths: false,
}

// Custom plan fixtures: the README light factory, a gate after the spec, and two independent loops.
const customPlan = (start: string, stages: Record<string, PlanStage>, workers: Record<string, PlanWorker>): StagePlan => ({
  version: 1,
  start,
  stages,
  workers,
})
const lightPlan = customPlan(
  'build',
  {
    build: { worker: 'builder', checks: true, next: 'review' },
    review: { workers: ['code-reviewer'], maxReworks: 2, next: { changes: 'build', pass: 'land' } },
  },
  { builder: { kind: 'builder' }, 'code-reviewer': { kind: 'reviewer' } },
)
const gatePlan = customPlan(
  'spec',
  {
    spec: { worker: 'spec-writer', gate: { ask: 'Approve this stage?' }, next: 'build' },
    build: { worker: 'builder', checks: true, next: 'review' },
    review: { workers: ['code-reviewer'], maxReworks: 2, next: { changes: 'build', pass: 'approve' } },
    approve: { worker: 'approver', next: { approve: 'land', escalate: 'human' } },
  },
  {
    'spec-writer': { kind: 'spec-writer' },
    builder: { kind: 'builder' },
    'code-reviewer': { kind: 'reviewer' },
    approver: { kind: 'approver' },
  },
)
const twoLoopPlan = customPlan(
  'build',
  {
    build: { worker: 'builder', next: 'review' },
    review: { workers: ['code-reviewer'], maxReworks: 2, next: { changes: 'build', pass: 'security' } },
    security: { workers: ['security-reviewer'], maxReworks: 1, next: { changes: 'fix', pass: 'done' } },
    fix: { worker: 'builder', next: 'security' },
    done: { worker: 'builder', next: 'human' },
  },
  {
    builder: { kind: 'builder' },
    'code-reviewer': { kind: 'reviewer' },
    'security-reviewer': { kind: 'reviewer' },
  },
)
const landingGuardFacts = { testsChanges: false, conflictRework: false, autonomy: 3, guardedPaths: false }

interface Row {
  name: string
  facts: Record<string, unknown>
  next: string | null
  reason: string
  counters?: Partial<typeof counters>
  plan?: StagePlan
  custom?: boolean
  reworkCounts?: Record<string, number>
  gate?: { stage: string; ask: string }
  reviewer?: string
}

// Job 008: the landing of an approved job. One case per row of the table, for the built-in plan and a custom one.
const landOk = { approval: 'approver', changed: false, autonomy: 3 }
const guardsOk = { testsChanges: false, guardedPaths: false }
const resolveOk = { stage: 'land:resolve', ...landOk, ...guardsOk, resolution: 'done' }
const reviewOk = { stage: 'land:review', ...landOk, ...guardsOk }
type LandCase = [name: string, facts: Record<string, unknown>, next: string, reason: string, checkFixes?: number, reviewer?: string]
const landCases: LandCase[] = [
  ...['land:merge', 'land:resolve', 'land:review'].flatMap((stage): LandCase[] => [
    [`${stage} failed`, { stage, failed: true }, 'human', 'failed'],
    [`${stage} without an approval`, { stage, approval: 'none', changed: true, autonomy: 1 }, 'human', 'no-approval'],
    [`${stage} with other code`, { stage, approval: 'approver', changed: true, autonomy: 1 }, 'human', 'approval-outdated'],
    [`${stage} by the approver at level 1`, { stage, ...landOk, autonomy: 1 }, 'human', 'autonomy-guard'],
  ]),
  ['a clean merge', { stage: 'land:merge', ...landOk, merge: 'clean' }, 'land', 'merge-clean'],
  ['a clean merge at level 1 that a person approved', { stage: 'land:merge', ...landOk, approval: 'human', autonomy: 1, merge: 'clean' }, 'land', 'merge-clean'],
  ['the first conflict', { stage: 'land:merge', ...landOk, merge: 'conflict', resolved: false }, 'land:resolve', 'resolve-conflict', 0],
  ['a second conflict', { stage: 'land:merge', ...landOk, merge: 'conflict', resolved: true }, 'human', 'merge-conflict'],
  ['an unfinished resolution', { ...resolveOk, resolution: 'unfinished', testsChanges: true, guardedPaths: true }, 'human', 'resolution-unfinished'],
  ['a resolution that lost tests', { ...resolveOk, testsChanges: true, guardedPaths: true }, 'human', 'tests-removed'],
  ['a resolution of a guarded path', { ...resolveOk, guardedPaths: true }, 'human', 'resolution-guarded-path'],
  ['a failed check', { ...resolveOk, checks: [0, 1, null] }, 'land:resolve', 'checks-failed', 2],
  ['a failed check that the base passes', { ...resolveOk, checks: [1], baseChecks: [0] }, 'land:resolve', 'checks-failed', 2],
  ['a failed check after 2 fixes', { ...resolveOk, checkFixes: 2, checks: [1] }, 'human', 'checks-failed-after-fixes', 2],
  ['an infra failure', { ...resolveOk, checks: [1], infraRetries: 0 }, 'land:resolve', 'checks-infra-retry'],
  ['an infra failure after a retry', { ...resolveOk, checks: [1], infraRetries: 1 }, 'human', 'infra'],
  ['a broken base', { ...resolveOk, checks: [1], baseChecks: [1] }, 'human', 'base-broken'],
  ['a checked resolution', { ...resolveOk, checks: [0, 0] }, 'land:review', 'resolution-checked', 1, 'code-reviewer'],
  ['tests lost at the review', { ...reviewOk, testsChanges: true, guardedPaths: true }, 'human', 'tests-removed'],
  ['a guarded path at the review', { ...reviewOk, guardedPaths: true, resolutionReview: 'PASS' }, 'human', 'resolution-guarded-path'],
  ['a rejected resolution', { ...reviewOk, resolutionReview: 'CHANGES' }, 'human', 'resolution-rejected'],
  ['an accepted resolution', { ...reviewOk, resolutionReview: 'PASS' }, 'land', 'approval-kept'],
]
const landRows: Row[] = landCases.flatMap(([name, facts, next, reason, checkFixes = 1, reviewer]) => {
  const common = { next, reason, counters: { checkFixes }, ...(reviewer ? { reviewer } : {}) }
  return [
    { ...common, name: `008 ${name}`, facts: { ...counters, checkFixes: 1, ...facts } },
    { ...common, name: `008 custom plan: ${name}`, plan: gatePlan, custom: true, reworkCounts: { review: 1 }, facts: { round: 1, checkFixes: 1, reworkCounts: { review: 1 }, ...facts } },
  ]
})

const rows: Row[] = [
  ...landRows,
  { name: 'new job', facts: { stage: 'new' }, next: 'triage', reason: 'start', counters: { round: 0, reworksLeft: 2, checkFixes: 0 } },
  { name: 'triage ready', facts: { stage: 'triage', ...counters, verdict: 'ready' }, next: 'spec', reason: 'triage-ready' },
  { name: 'triage needs-criteria', facts: { stage: 'triage', ...counters, verdict: 'needs-criteria' }, next: 'human', reason: 'triage-stopped' },
  { name: 'triage duplicate', facts: { stage: 'triage', ...counters, verdict: 'duplicate' }, next: 'human', reason: 'triage-stopped' },
  { name: 'triage without a valid verdict', facts: { stage: 'triage', ...counters, verdict: 'none' }, next: 'spec', reason: 'triage-failed' },
  { name: 'spec with low confidence at level 3', facts: { stage: 'spec', ...counters, confidence: 'low', autonomy: 3 }, next: 'human', reason: 'spec-needs-answers' },
  { name: 'spec with low confidence at level 1', facts: { stage: 'spec', ...counters, confidence: 'low', autonomy: 1 }, next: 'human', reason: 'spec-needs-answers' },
  { name: 'spec without a confidence section', facts: { stage: 'spec', ...counters, confidence: 'missing', autonomy: 5 }, next: 'human', reason: 'spec-needs-answers' },
  { name: 'spec high at level 1', facts: { stage: 'spec', ...counters, confidence: 'high', autonomy: 1 }, next: 'human', reason: 'spec-waits-for-approval' },
  ...[2, 3, 4, 5].map(autonomy => ({
    name: `spec high at level ${autonomy}`,
    facts: { stage: 'spec', ...counters, confidence: 'high', autonomy },
    next: 'build',
    reason: 'spec-ready',
  })),
  { name: 'every check passed', facts: { stage: 'build', round: 0, reworksLeft: 2, checkFixes: 1, checks: [0, 0, 0] }, next: 'review', reason: 'checks-passed', counters: { round: 1, checkFixes: 1 } },
  { name: 'a check failed, no fix yet', facts: { stage: 'build', ...counters, checks: [0, 1, null] }, next: 'build', reason: 'checks-failed', counters: { checkFixes: 1 } },
  { name: 'a check failed after 1 fix', facts: { stage: 'build', ...counters, checkFixes: 1, checks: [2] }, next: 'build', reason: 'checks-failed', counters: { checkFixes: 2 } },
  { name: 'a check failed after 2 fixes', facts: { stage: 'build', ...counters, checkFixes: 2, checks: [0, 1, null] }, next: 'human', reason: 'checks-failed-after-fixes', counters: { checkFixes: 2 } },
  { name: 'base fails a check and checkFixes stays 1', facts: { stage: 'build', ...counters, checkFixes: 1, checks: [0, 1, null], baseChecks: [0, 3] }, next: 'human', reason: 'base-broken', counters: { checkFixes: 1 } },
  { name: 'base fails the first check with checkFixes 0', facts: { stage: 'build', ...counters, checks: [1, null], baseChecks: [2] }, next: 'human', reason: 'base-broken', counters: { checkFixes: 0 } },
  { name: 'base passes and the branch fails with checkFixes 0', facts: { stage: 'build', ...counters, checks: [0, 1, null], baseChecks: [0, 0] }, next: 'build', reason: 'checks-failed', counters: { checkFixes: 1 } },
  { name: 'base passes and the branch fails with checkFixes 1', facts: { stage: 'build', ...counters, checkFixes: 1, checks: [0, 1, null], baseChecks: [0, 0] }, next: 'build', reason: 'checks-failed', counters: { checkFixes: 2 } },
  { name: 'base passes and the branch fails with checkFixes 2', facts: { stage: 'build', ...counters, checkFixes: 2, checks: [0, 1, null], baseChecks: [0, 0] }, next: 'human', reason: 'checks-failed-after-fixes', counters: { checkFixes: 2 } },
  { name: 'an infra failure with no retry yet', facts: { stage: 'build', ...counters, checkFixes: 1, checks: [0, 1, null], infraRetries: 0 }, next: 'build', reason: 'checks-infra-retry', counters: { checkFixes: 1 } },
  { name: 'an infra failure after one retry', facts: { stage: 'build', ...counters, checkFixes: 1, checks: [0, 1, null], infraRetries: 1 }, next: 'human', reason: 'infra', counters: { checkFixes: 1 } },
  {
    name: 'a custom checks stage stops on a broken base with checkFixes unchanged',
    plan: lightPlan,
    facts: { stage: 'build', round: 1, checkFixes: 1, reworkCounts: { review: 0 }, checks: [1], baseChecks: [2] },
    next: 'human',
    reason: 'base-broken',
    custom: true,
    reworkCounts: { review: 0 },
    counters: { checkFixes: 1 },
  },
  {
    name: 'a custom checks stage retries an infra failure in place',
    plan: lightPlan,
    facts: { stage: 'build', round: 1, checkFixes: 1, reworkCounts: { review: 0 }, checks: [0, 1, null], infraRetries: 0 },
    next: 'build',
    reason: 'checks-infra-retry',
    custom: true,
    reworkCounts: { review: 0 },
    counters: { checkFixes: 1 },
  },
  {
    name: 'a custom checks stage stops on an infra failure after one retry',
    plan: lightPlan,
    facts: { stage: 'build', round: 1, checkFixes: 1, reworkCounts: { review: 0 }, checks: [0, 1, null], infraRetries: 1 },
    next: 'human',
    reason: 'infra',
    custom: true,
    reworkCounts: { review: 0 },
    counters: { checkFixes: 1 },
  },
  {
    name: 'a custom checks stage sends a branch failure with a passing base to the builder',
    plan: lightPlan,
    facts: { stage: 'build', round: 1, checkFixes: 1, reworkCounts: { review: 0 }, checks: [0, 1, null], baseChecks: [0, 0] },
    next: 'build',
    reason: 'checks-failed',
    custom: true,
    reworkCounts: { review: 0 },
    counters: { checkFixes: 2 },
  },
  {
    name: 'a custom checks stage sends a branch failure with a passing base to the builder from 0',
    plan: lightPlan,
    facts: { stage: 'build', round: 1, checkFixes: 0, reworkCounts: { review: 0 }, checks: [0, 1, null], baseChecks: [0, 0] },
    next: 'build',
    reason: 'checks-failed',
    custom: true,
    reworkCounts: { review: 0 },
    counters: { checkFixes: 1 },
  },
  {
    name: 'a custom checks stage stops after two fixes with a passing base',
    plan: lightPlan,
    facts: { stage: 'build', round: 1, checkFixes: 2, reworkCounts: { review: 0 }, checks: [0, 1, null], baseChecks: [0, 0] },
    next: 'human',
    reason: 'checks-failed-after-fixes',
    custom: true,
    reworkCounts: { review: 0 },
    counters: { checkFixes: 2 },
  },
  { name: 'a review asks for changes', facts: { stage: 'review', ...counters, reviews: { ...allReviews, ux: 'CHANGES' } }, next: 'build', reason: 'changes', counters: { reworksLeft: 1 } },
  { name: 'the test guard asks for changes', facts: { stage: 'review', ...counters, reviews: { ...allReviews, tests: 'CHANGES' } }, next: 'build', reason: 'changes', counters: { reworksLeft: 1 } },
  { name: 'changes with the last rework left', facts: { stage: 'review', ...counters, reworksLeft: 1, reviews: { ...allReviews, code: 'CHANGES' } }, next: 'build', reason: 'changes', counters: { reworksLeft: 0 } },
  { name: 'changes with no rework left', facts: { stage: 'review', ...counters, reworksLeft: 0, reviews: { ...allReviews, code: 'CHANGES' } }, next: 'approve', reason: 'reworks-used-up', counters: { reworksLeft: 0 } },
  { name: 'every review passed', facts: { stage: 'review', ...counters, reviews: allReviews }, next: 'approve', reason: 'reviews-passed' },
  { name: 'a scenario FAIL with no rework left', facts: { stage: 'review', ...counters, reworksLeft: 0, scenarios: 'FAIL' }, next: 'human', reason: 'scenarios-failed', counters: { reworksLeft: 0 } },
  { name: 'a human CHANGES left in reviews counts like any review', facts: { stage: 'review', ...counters, reviews: { ...allReviews, human: 'CHANGES' } }, next: 'build', reason: 'changes', counters: { reworksLeft: 1 } },
  {
    name: 'a custom reviewer of the plan decides',
    plan: custom,
    facts: { stage: 'review', ...counters, reviews: { security: 'PASS', a11y: 'CHANGES' } },
    next: 'build',
    reason: 'changes',
    counters: { reworksLeft: 1 },
  },
  { name: 'approve: tests removed whatever the decision', facts: { ...approveFacts, testsChanges: true }, next: 'human', reason: 'tests-removed' },
  { name: 'approve: conflict rework, APPROVE', facts: { ...approveFacts, conflictRework: true }, next: 'human', reason: 'conflict-rework' },
  { name: 'approve: conflict rework, ESCALATE', facts: { ...approveFacts, conflictRework: true, decision: 'ESCALATE' }, next: 'human', reason: 'conflict-rework' },
  { name: 'approve: ESCALATE', facts: { ...approveFacts, decision: 'ESCALATE' }, next: 'human', reason: 'escalated' },
  { name: 'approve: APPROVE at level 1', facts: { ...approveFacts, autonomy: 1 }, next: 'human', reason: 'autonomy-guard' },
  { name: 'approve: APPROVE with a guarded path', facts: { ...approveFacts, guardedPaths: true }, next: 'human', reason: 'autonomy-guard' },
  ...[2, 3, 4, 5].map(autonomy => ({ name: `approve: APPROVE at level ${autonomy}`, facts: { ...approveFacts, autonomy }, next: 'land', reason: 'approved' })),
  { name: 'a step failed in build', facts: { stage: 'build', ...counters, failed: true }, next: 'human', reason: 'failed' },
  { name: 'a step failed in land', facts: { stage: 'land', ...counters, failed: true }, next: 'human', reason: 'failed' },
  { name: 'approve command at the level 1 spec stop', facts: { stage: 'command:approve', ...counters, stoppedAtSpec: true, hasBuild: false }, next: 'build', reason: 'spec-approved' },
  { name: 'approve command with a build', facts: { stage: 'command:approve', ...counters, stoppedAtSpec: false, hasBuild: true }, next: 'land', reason: 'human-approved' },
  { name: 'approve command without a build', facts: { stage: 'command:approve', ...counters, stoppedAtSpec: false, hasBuild: false }, next: null, reason: 'nothing-built' },
  { name: 'rework command without a build', facts: { stage: 'command:rework', ...counters, hasBuild: false }, next: 'spec', reason: 'rework-spec' },
  { name: 'rework command with a build', facts: { stage: 'command:rework', round: 3, reworksLeft: 0, checkFixes: 2, hasBuild: true }, next: 'build', reason: 'rework', counters: { round: 3, reworksLeft: 2, checkFixes: 0 } },
  { name: 'conflict rework (a build, whatever else)', facts: { stage: 'command:rework', ...counters, hasBuild: true }, next: 'build', reason: 'rework', counters: { reworksLeft: 2, checkFixes: 0 } },
  {
    name: 'a custom gate always stops',
    plan: gatePlan,
    facts: { stage: 'spec', round: 1, checkFixes: 0, reworkCounts: { review: 0 } },
    next: 'human',
    reason: 'gate',
    custom: true,
    reworkCounts: { review: 0 },
    gate: { stage: 'spec', ask: 'Approve this stage?' },
  },
  {
    name: 'a custom gate rework reruns its stage',
    plan: gatePlan,
    facts: { stage: 'spec', round: 1, checkFixes: 0, reworkCounts: { review: 0 }, gateAnswer: 'rework' },
    next: 'spec',
    reason: 'gate-rework',
    custom: true,
    reworkCounts: { review: 0 },
  },
  {
    name: 'a custom stage cannot land without an approval',
    plan: lightPlan,
    facts: { stage: 'review', round: 1, checkFixes: 0, reworkCounts: { review: 0 }, reviews: { code: 'PASS' } },
    next: 'human',
    reason: 'no-approval',
    custom: true,
    reworkCounts: { review: 0 },
  },
]

describe('AC-1: the built-in plan', () => {
  test('has the stages of the format, with the reviewers of the repo', () => {
    expect(builtinStages(['a', 'b'])).toEqual({
      triage: { worker: 'triager', next: 'spec' },
      spec: { worker: 'spec-writer', next: 'build' },
      build: { worker: 'builder', checks: true, next: 'review' },
      review: { workers: ['a', 'b'], maxReworks: 2, next: { changes: 'build', pass: 'approve' } },
      approve: { worker: 'approver', next: { approve: 'land', escalate: 'human' } },
    })
    expect(plan.stages.review.workers).toEqual([...BUILTIN_REVIEWERS])
    expect(custom.stages.review.workers).toEqual(['security-reviewer', 'a11y'])
  })

  test('has one worker for each stage, the estimator and each reviewer, and no planner', () => {
    expect(Object.keys(plan.workers)).toEqual([
      'triager',
      'spec-writer',
      'builder',
      'estimator',
      'verifier',
      'approver',
      'retro',
      'scorer',
      ...BUILTIN_REVIEWERS,
    ])
    expect(plan.workers.triager).toEqual({ kind: 'triager' })
    expect(plan.workers['code-reviewer']).toEqual({ kind: 'reviewer' })
  })

  test('applies defaults.model to every worker, keeps a worker model and its command', () => {
    const p = planFromFactory({
      reviewers: ['code-reviewer'],
      model: 'opus',
      workers: { builder: { kind: 'builder', model: 'sonnet', command: 'codex exec < {promptFile}', timeoutMin: 20, prompt: 'Build.' } },
    })
    expect(p.workers.builder).toEqual({ kind: 'builder', model: 'sonnet', command: 'codex exec < {promptFile}', timeoutMin: 20, prompt: 'Build.' })
    expect(p.workers.triager).toEqual({ kind: 'triager', model: 'opus' })
    expect(parsePlan(JSON.stringify(p))).toEqual({ plan: p })
  })

  test('from settings.json: models and agents of the roles, nothing else', () => {
    const p = planFromSettings({
      models: { builder: 'haiku', approver: 'opus' },
      agents: { 'code-reviewer': { command: 'gemini < {promptFile}', timeoutMin: 10 } },
    })
    expect(p.workers.builder).toEqual({ kind: 'builder', model: 'haiku' })
    expect(p.workers['code-reviewer']).toEqual({ kind: 'reviewer', command: 'gemini < {promptFile}', timeoutMin: 10 })
    expect(p.workers.approver).toEqual({ kind: 'approver', model: 'opus' })
  })

  test('the reasons that end at a person are reasons', () => {
    for (const reason of HUMAN_REASONS) expect(REASONS).toContain(reason)
  })
})

describe('AC-5: every transition of today\'s loop', () => {
  test.each(rows)('$name', row => {
    const result = nextStep(row.plan ?? plan, row.facts)
    const expected = row.custom
      ? {
          next: row.next,
          reason: row.reason,
          round: 1,
          checkFixes: 0,
          reworkCounts: row.reworkCounts ?? {},
          ...(row.gate ? { gate: row.gate } : {}),
          ...(row.reviewer ? { reviewer: row.reviewer } : {}),
          ...(row.counters ?? {}),
        }
      : {
          next: row.next,
          reason: row.reason,
          round: 1,
          reworksLeft: 2,
          checkFixes: 0,
          ...(row.reviewer ? { reviewer: row.reviewer } : {}),
          ...(row.counters ?? {}),
        }
    expect(result).toEqual(expected as never)
  })

  test('every reason of the module has a row, but `failed` and the command ones', () => {
    const used = new Set(rows.map(r => r.reason))
    for (const reason of REASONS) expect([reason, used.has(reason)]).toEqual([reason, true])
  })

  test('the rework limit comes from the plan', () => {
    const p: StagePlan = { ...plan, stages: { ...plan.stages, review: { ...plan.stages.review, maxReworks: 2 } } }
    expect(nextStep(p, { stage: 'new' })).toMatchObject({ reworksLeft: 2 })
  })
})

describe('AC-6: the order at approve', () => {
  const hit = (extra: Record<string, unknown>) => (nextStep(plan, { ...approveFacts, ...extra }) as { reason: string }).reason

  test('removed tests, conflict rework, ESCALATE, autonomy guard, then land', () => {
    const all = { testsChanges: true, conflictRework: true, decision: 'ESCALATE', autonomy: 1, guardedPaths: true }
    expect(hit(all)).toBe('tests-removed')
    expect(hit({ ...all, testsChanges: false })).toBe('conflict-rework')
    expect(hit({ ...all, testsChanges: false, conflictRework: false })).toBe('escalated')
    expect(hit({ ...all, testsChanges: false, conflictRework: false, decision: 'APPROVE' })).toBe('autonomy-guard')
    expect(hit({ ...all, testsChanges: false, conflictRework: false, decision: 'APPROVE', autonomy: 5, guardedPaths: false })).toBe('approved')
  })

  test('two at once: tests and ESCALATE, conflict and guard, ESCALATE and guard', () => {
    expect(hit({ testsChanges: true, decision: 'ESCALATE' })).toBe('tests-removed')
    expect(hit({ conflictRework: true, guardedPaths: true })).toBe('conflict-rework')
    expect(hit({ decision: 'ESCALATE', autonomy: 1 })).toBe('escalated')
    expect(hit({ testsChanges: true, autonomy: 1 })).toBe('tests-removed')
  })

  test('no plan lets a job land past the guards', () => {
    for (const p of [plan, custom]) {
      for (const autonomy of [1, 2, 3, 4, 5])
        for (const guardedPaths of [true, false])
          for (const decision of ['APPROVE', 'ESCALATE'])
            for (const testsChanges of [true, false])
              for (const conflictRework of [true, false]) {
                const r = nextStep(p, { ...approveFacts, autonomy, guardedPaths, decision, testsChanges, conflictRework }) as { next: string }
                const safe = decision === 'APPROVE' && autonomy !== 1 && !guardedPaths && !testsChanges && !conflictRework
                expect(r.next).toBe(safe ? 'land' : 'human')
              }
    }
  })
})

describe('AC-7: bad facts', () => {
  const error = (facts: unknown, p: StagePlan = plan) => (nextStep(p, facts) as { error: string }).error

  test.each([
    ['not an object', [], 'facts must be one JSON object'],
    ['a string', 'x', 'facts must be one JSON object'],
    ['a missing stage', {}, 'fact stage must be one of'],
    ['an unknown stage', { stage: 'deploy' }, 'fact stage must be one of'],
    ['an unknown fact', { stage: 'new', note: 'hi' }, 'fact note is not known'],
    ['a missing counter', { stage: 'triage', round: 0, reworksLeft: 2, verdict: 'ready' }, 'fact checkFixes must be a whole number'],
    ['a counter of the wrong type', { stage: 'triage', ...counters, round: '1', verdict: 'ready' }, 'fact round must be a whole number'],
    ['a negative counter', { stage: 'triage', ...counters, reworksLeft: -1, verdict: 'ready' }, 'fact reworksLeft must be a whole number'],
    ['a missing verdict', { stage: 'triage', ...counters }, 'fact verdict must be one of'],
    ['an unknown verdict', { stage: 'triage', ...counters, verdict: 'maybe' }, 'fact verdict must be one of'],
    ['a missing confidence', { stage: 'spec', ...counters, autonomy: 3 }, 'fact confidence must be one of'],
    ['a missing autonomy level', { stage: 'spec', ...counters, confidence: 'high' }, 'fact autonomy must be a whole number from 1 to 5'],
    ['an autonomy level of 6', { stage: 'spec', ...counters, confidence: 'high', autonomy: 6 }, 'fact autonomy must be a whole number from 1 to 5'],
    ['a missing autonomy level at approve', { ...approveFacts, autonomy: undefined }, 'fact autonomy must be'],
    ['no checks', { stage: 'build', ...counters }, 'fact checks must be a list with at least one exit code'],
    ['an empty check list', { stage: 'build', ...counters, checks: [] }, 'fact checks must be a list with at least one exit code'],
    ['a check that is a string', { stage: 'build', ...counters, checks: ['0'] }, 'fact checks must hold only whole numbers and null'],
    ['a null without a failure', { stage: 'build', ...counters, checks: [0, null] }, 'fact checks has a null'],
    ['no reviews', { stage: 'review', ...counters }, 'fact reviews must be an object'],
    ['a pending review', { stage: 'review', ...counters, reviews: { ...allReviews, ui: 'pending' } }, 'fact reviews.ui must be PASS or CHANGES'],
    ['a reviewer without a verdict', { stage: 'review', ...counters, reviews: { security: 'PASS', ux: 'PASS', ui: 'PASS' } }, 'fact reviews.code is missing'],
    ['a missing decision', { ...approveFacts, decision: undefined }, 'fact decision must be one of'],
    ['a decision in lower case', { ...approveFacts, decision: 'approve' }, 'fact decision must be one of'],
    ['a flag that is a string', { ...approveFacts, testsChanges: 'no' }, 'fact testsChanges must be true or false'],
    ['a missing guard flag', { ...approveFacts, guardedPaths: undefined }, 'fact guardedPaths must be true or false'],
    ['failed that is not a boolean', { stage: 'build', ...counters, failed: 'yes' }, 'fact failed must be true or false'],
    ['a missing hasBuild', { stage: 'command:rework', ...counters }, 'fact hasBuild must be true or false'],
    ['land without a failure', { stage: 'land', ...counters }, 'stage land has no next stage'],
    ['baseChecks without a failed check', { stage: 'build', ...counters, checks: [0, 0], baseChecks: [0, 0] }, 'fact baseChecks needs a failed check'],
    ['infraRetries without a failed check', { stage: 'build', ...counters, checks: [0], infraRetries: 0 }, 'fact infraRetries needs a failed check'],
    ['baseChecks and infraRetries together', { stage: 'build', ...counters, checks: [1], baseChecks: [1], infraRetries: 0 }, 'fact baseChecks and infraRetries cannot be used together'],
    ['baseChecks on a stage without checks', { stage: 'review', ...counters, reviews: allReviews, baseChecks: [0] }, 'fact baseChecks is only for a stage with checks: true'],
    ['infraRetries on a stage without checks', { stage: 'triage', ...counters, verdict: 'ready', infraRetries: 1 }, 'fact infraRetries is only for a stage with checks: true'],
    ['baseChecks without a checks fact', { stage: 'build', ...counters, baseChecks: [0] }, 'fact baseChecks needs a failed check'],
    ['a baseChecks entry that is not an integer', { stage: 'build', ...counters, checks: [1], baseChecks: ['1'] }, 'fact baseChecks must hold only whole-number exit codes'],
    ['a baseChecks entry that is null', { stage: 'build', ...counters, checks: [1], baseChecks: [null] }, 'fact baseChecks must hold only whole-number exit codes'],
    ['a baseChecks non-zero entry before the last', { stage: 'build', ...counters, checks: [0, 1], baseChecks: [1, 0] }, 'fact baseChecks must be zero before its last entry'],
    ['baseChecks longer than the failed branch check', { stage: 'build', ...counters, checks: [1], baseChecks: [0, 0] }, 'fact baseChecks must not be longer'],
    ['baseChecks all zeros shorter than the failed branch check', { stage: 'build', ...counters, checks: [0, 0, 1], baseChecks: [0, 0] }, 'fact baseChecks must reach the failed branch check'],
    ['infraRetries of 2', { stage: 'build', ...counters, checks: [1], infraRetries: 2 }, 'fact infraRetries must be 0 or 1'],
    ['infraRetries of -1', { stage: 'build', ...counters, checks: [1], infraRetries: -1 }, 'fact infraRetries must be 0 or 1'],
    ['infraRetries that is not a number', { stage: 'build', ...counters, checks: [1], infraRetries: '0' }, 'fact infraRetries must be 0 or 1'],
  ])('%s', (_name, facts, message) => {
    const text = error(facts)
    expect(text).toContain(message)
    // The message names a fact, not a value of the job.
    expect(text).not.toContain('maybe')
  })

  test('a reviewer of a custom plan needs a verdict, and an extra review key counts like any review', () => {
    expect(error({ stage: 'review', ...counters, reviews: { security: 'PASS' } }, custom)).toContain('fact reviews.a11y is missing')
    const extra = nextStep(plan, { stage: 'review', ...counters, reviews: { ...allReviews, legacy: 'CHANGES' } })
    expect(extra).toMatchObject({ next: 'build', reason: 'changes' })
  })

  test('a null after a failure did not run', () => {
    expect(nextStep(plan, { stage: 'build', ...counters, checks: [1, null, null] })).toMatchObject({ reason: 'checks-failed' })
  })

  test('bad baseChecks and infraRetries facts on a custom checks stage name their fact', () => {
    expect(error({ stage: 'build', round: 1, checkFixes: 0, reworkCounts: { review: 0 }, checks: [0], baseChecks: [0] }, lightPlan)).toContain('fact baseChecks needs a failed check')
    expect(error({ stage: 'build', round: 1, checkFixes: 0, reworkCounts: { review: 0 }, checks: [1], baseChecks: [2, 0] }, lightPlan)).toContain('fact baseChecks must be zero before its last entry')
    expect(error({ stage: 'build', round: 1, checkFixes: 0, reworkCounts: { review: 0 }, checks: [1], infraRetries: 2 }, lightPlan)).toContain('fact infraRetries must be 0 or 1')
  })
})

describe('the check of a saved plan', () => {
  const good = JSON.stringify(plan)
  const edit = (change: (p: any) => void) => {
    const p = JSON.parse(good)
    change(p)
    return parsePlan(JSON.stringify(p)) as { plan?: StagePlan; error?: string }
  }

  test('accepts what the builders write, and a custom reviewer list', () => {
    expect(parsePlan(good)).toEqual({ plan })
    expect(parsePlan(JSON.stringify(custom))).toEqual({ plan: custom })
  })

  test.each([
    ['bad JSON', () => parsePlan('{'), 'plan.json is not valid JSON'],
    ['an array', () => parsePlan('[]'), 'plan.json: the top level'],
    ['another version', () => edit(p => (p.version = 2)), 'version must be 1'],
    ['an extra key', () => edit(p => (p.checks = ['npm test'])), 'checks is not a key'],
    ['an empty reviewer list', () => edit(p => (p.stages.review.workers = [])), 'at least one reviewer'],
    ['a changed next target', () => edit(p => (p.stages.build.next = 'approve')), 'stages differ'],
    ['another maxReworks', () => edit(p => (p.stages.review.maxReworks = 9)), 'stages differ'],
    ['an extra stage', () => edit(p => (p.stages.deploy = { worker: 'builder', next: 'land' })), 'stages differ'],
    ['a missing worker', () => edit(p => delete p.workers.builder), 'workers.builder is missing'],
    ['a worker of the wrong kind', () => edit(p => (p.workers.builder.kind = 'reviewer')), 'workers.builder.kind must be builder'],
    ['an invalid model', () => edit(p => (p.workers.builder.model = 'opsu')), 'workers.builder.model'],
    ['a command on an approver', () => edit(p => (p.workers.approver.command = 'x')), 'not allowed for a worker of kind approver'],
    ['a bad placeholder', () => edit(p => (p.workers.builder.command = 'run {x}')), 'workers.builder.command'],
    ['a time limit without a command', () => edit(p => (p.workers.builder.timeoutMin = 5)), 'needs a command'],
    ['an empty prompt', () => edit(p => (p.workers.builder.prompt = ' ')), 'workers.builder.prompt'],
    ['a worker the plan does not run', () => edit(p => (p.workers.planner = { kind: 'planner' })), 'workers.planner is not a worker'],
    ['a key outside the entry', () => edit(p => (p.workers.builder.secret = 1)), 'workers.builder.secret'],
    ['a reviewer listed twice', () => edit(p => p.stages.review.workers.push('code-reviewer')), 'twice'],
    ['a reviewer named like a review key of the factory', () => edit(p => (p.stages.review.workers = ['tests'])), 'already used'],
    ['a reviewer with a reserved name', () => edit(p => (p.stages.review.workers = ['orchestrator'])), 'for something else'],
  ] as const)('%s', (_name, run, message) => {
    const result = run() as { error?: string; plan?: StagePlan }
    expect(result.plan).toBeUndefined()
    expect(result.error).toContain(message)
    expect(result.error).toContain('plan.json')
  })
})


describe('052: custom plans keep the built-in plan unchanged and route custom stages', () => {
  test('AC-1: planFromFactory keeps custom stages in file order with start and every stage worker resolved', () => {
    const p = planFromFactory({
      reviewers: [],
      model: 'opus',
      stages: {
        build: { worker: 'builder', checks: true, prompt: 'Build it.', next: 'review' },
        review: {
          workers: ['code-reviewer', 'a11y'],
          gate: { when: 'the diff is risky', ask: 'Approve the review?' },
          maxReworks: 2,
          next: { changes: 'build', pass: 'land' },
        },
      },
      workers: {
        builder: { kind: 'builder', command: 'codex exec < {promptFile}', timeoutMin: 20 },
        a11y: { kind: 'reviewer', model: 'sonnet', prompt: 'Check a11y.' },
        unused: { kind: 'builder', prompt: 'Not in a stage.' },
      },
    })
    expect(p.start).toBe('build')
    expect(Object.keys(p.stages)).toEqual(['build', 'review'])
    expect(p.stages.build).toEqual({ worker: 'builder', checks: true, prompt: 'Build it.', next: 'review' })
    expect(p.stages.review).toEqual({
      workers: ['code-reviewer', 'a11y'],
      gate: { when: 'the diff is risky', ask: 'Approve the review?' },
      maxReworks: 2,
      next: { changes: 'build', pass: 'land' },
    })
    expect(p.workers).toEqual({
      builder: { kind: 'builder', model: 'opus', command: 'codex exec < {promptFile}', timeoutMin: 20 },
      'code-reviewer': { kind: 'reviewer', model: 'opus' },
      a11y: { kind: 'reviewer', model: 'sonnet', prompt: 'Check a11y.' },
    })
    expect(parsePlan(JSON.stringify(p))).toEqual({ plan: p })
  })

  test('AC-2: without stages, planFromFactory is exactly the built-in plan', () => {
    const p = planFromFactory({ reviewers: [...BUILTIN_REVIEWERS], workers: {} })
    expect(p).toEqual(planFromSettings({}))
    expect(p.start).toBeUndefined()
    expect(p.stages.review.workers).toEqual([...BUILTIN_REVIEWERS])
  })

  test('AC-10: parsePlan accepts a custom plan and refuses malformed ones without reading disk', () => {
    const saved = JSON.parse(JSON.stringify(lightPlan))
    expect(parsePlan(JSON.stringify(saved))).toEqual({ plan: saved })
    const edit = (change: (p: any) => void) => {
      const p = JSON.parse(JSON.stringify(lightPlan))
      change(p)
      return parsePlan(JSON.stringify(p)) as { plan?: StagePlan; error?: string }
    }
    const cases: [string, (p: any) => void, string][] = [
      ['a missing start', (p) => delete p.start, 'stages differ'],
      ['a start that is not a stage', (p) => (p.start = 'nope'), 'start'],
      ['no stages', (p) => (p.stages = {}), 'at least one stage'],
      ['an unknown stage key', (p) => (p.stages.build.secret = 1), 'stages.build.secret'],
      ['a missing next', (p) => delete p.stages.build.next, 'stages.build.next'],
      ['an unknown stage target', (p) => (p.stages.build.next = 'nope'), 'not a stage'],
      ['an unknown worker', (p) => (p.stages.build.worker = 'nobody'), 'not in workers'],
      ['a missing verdict', (p) => delete p.stages.review.next.changes, 'next.changes is required'],
      ['an extra verdict', (p) => (p.stages.review.next.extra = 'land'), 'not a verdict'],
      ['a reserved stage name', (p) => (p.stages = { ...p.stages, land: { worker: 'builder', next: 'land' } }), 'something else'],
      ['a verdict map on a builder', (p) => (p.stages.build.next = { pass: 'land', changes: 'land' }), 'only a reviewer or approver'],
      ['an unreachable stage', (p) => (p.stages.spare = { worker: 'builder', next: 'land' }), 'cannot be reached'],
      ['an unbounded loop', (p) => {
        p.stages.build.next = 'review'
        p.stages.review.next.pass = 'review'
      }, 'for ever'],
      ['a bad maxReworks', (p) => (p.stages.review.maxReworks = 11), 'maxReworks'],
      ['maxReworks on a builder', (p) => (p.stages.build.maxReworks = 1), 'only allowed on a reviewer'],
      ['a gate without ask', (p) => (p.stages.build.gate = { when: 'x' }), 'gate.ask'],
      ['a gate unknown key', (p) => (p.stages.build.gate = { ask: 'ok', extra: 1 }), 'gate.extra'],
      ['a prompt file object', (p) => (p.stages.build.prompt = { file: '/etc/passwd' }), 'prompt must be a non-empty string'],
      ['a worker not used by a stage', (p) => (p.workers.spare = { kind: 'builder' }), 'workers.spare'],
    ]
    for (const [what, change, message] of cases) {
      const r = edit(change)
      expect([what, r.plan]).toEqual([what, undefined])
      expect([what, r.error]).toEqual([what, expect.stringContaining('plan.json')])
      expect([what, r.error]).toEqual([what, expect.stringContaining(message)])
    }
    // A prompt is plain text in a plan, never read from disk; a string with a path stays text.
    expect(edit((p) => (p.stages.build.prompt = 'stages/missing.md')).plan).toBeDefined()
  })

  test('AC-11: parallel reviewers and approvers wait for all and join their verdicts', () => {
    const parallel = customPlan(
      'review',
      {
        review: {
          workers: ['security-reviewer', 'code-reviewer'],
          maxReworks: 2,
          next: { changes: 'build', pass: 'after' },
        },
        build: { worker: 'builder', next: 'review' },
        after: { worker: 'builder', next: 'human' },
      },
      { 'security-reviewer': { kind: 'reviewer' }, 'code-reviewer': { kind: 'reviewer' }, builder: { kind: 'builder' } },
    )
    const base = { stage: 'review', round: 1, checkFixes: 0, reworkCounts: { review: 0 } }
    expect(nextStep(parallel, { ...base, reviews: { security: 'PASS', code: 'CHANGES' } })).toMatchObject({
      next: 'build',
      reason: 'changes',
      reworkCounts: { review: 1 },
    })
    expect(nextStep(parallel, { ...base, reviews: { security: 'PASS', code: 'PASS' } })).toMatchObject({
      next: 'after',
      reason: 'reviews-passed',
    })
    expect(nextStep(parallel, { ...base, reviews: { security: 'PASS' } })).toEqual({
      error: 'fact reviews.code is missing: that reviewer has no verdict',
    })

    const approvers = customPlan(
      'approve',
      { approve: { workers: ['approver', 'approver2'], next: { approve: 'land', escalate: 'human' } } },
      { approver: { kind: 'approver' }, approver2: { kind: 'approver' } },
    )
    const facts = { stage: 'approve', round: 1, checkFixes: 0, reworkCounts: {}, ...landingGuardFacts }
    expect(nextStep(approvers, { ...facts, decisions: { approver: 'APPROVE', approver2: 'ESCALATE' } })).toMatchObject({
      next: 'human',
      reason: 'escalated',
    })
    expect(nextStep(approvers, { ...facts, decisions: { approver: 'APPROVE', approver2: 'APPROVE' } })).toMatchObject({
      next: 'land',
      reason: 'approved',
    })
    expect(nextStep(approvers, { ...facts, decisions: { approver: 'APPROVE' } })).toEqual({
      error: 'fact decisions.approver2 is missing: that approver has no verdict',
    })
  })

  test('AC-12: each custom reviewer stage has its own rework count, default 2, limit and maxReworks 0', () => {
    const loop = customPlan(
      'build',
      {
        build: { worker: 'builder', next: 'review' },
        review: { workers: ['code-reviewer'], next: { changes: 'build', pass: 'done' } },
        done: { worker: 'builder', next: 'human' },
      },
      { builder: { kind: 'builder' }, 'code-reviewer': { kind: 'reviewer' } },
    )
    const facts = (counts: Record<string, number> = {}) => ({
      stage: 'review',
      round: 1,
      checkFixes: 0,
      reworkCounts: counts,
      reviews: { code: 'CHANGES' },
    })
    expect(nextStep(loop, { stage: 'new' })).toEqual({
      next: 'build',
      reason: 'start',
      round: 0,
      checkFixes: 0,
      reworkCounts: { review: 0 },
    })
    expect(nextStep(loop, facts({ review: 0 }))).toMatchObject({ next: 'build', reason: 'changes', reworkCounts: { review: 1 } })
    expect(nextStep(loop, facts({ review: 1 }))).toMatchObject({ next: 'build', reason: 'changes', reworkCounts: { review: 2 } })
    expect(nextStep(loop, facts({ review: 2 }))).toMatchObject({
      next: 'done',
      reason: 'reworks-used-up',
      reworkCounts: { review: 2 },
    })

    const zero = customPlan(
      'review',
      {
        review: { workers: ['code-reviewer'], maxReworks: 0, next: { changes: 'build', pass: 'done' } },
        build: { worker: 'builder', next: 'review' },
        done: { worker: 'builder', next: 'human' },
      },
      { builder: { kind: 'builder' }, 'code-reviewer': { kind: 'reviewer' } },
    )
    expect(nextStep(zero, facts({ review: 0 }))).toMatchObject({
      next: 'done',
      reason: 'reworks-used-up',
      reworkCounts: { review: 0 },
    })

    const reviewChanges = (counts: Record<string, number>, reviews = { code: 'CHANGES' }) =>
      nextStep(twoLoopPlan, {
        stage: 'review',
        round: 1,
        checkFixes: 0,
        reworkCounts: counts,
        reviews,
      })
    expect(reviewChanges({ review: 0, security: 0 })).toMatchObject({
      next: 'build',
      reworkCounts: { review: 1, security: 0 },
    })
    const securityChanges = (counts: Record<string, number>) =>
      nextStep(twoLoopPlan, {
        stage: 'security',
        round: 1,
        checkFixes: 0,
        reworkCounts: counts,
        reviews: { security: 'CHANGES' },
      })
    expect(securityChanges({ review: 1, security: 0 })).toMatchObject({
      next: 'fix',
      reason: 'changes',
      reworkCounts: { review: 1, security: 1 },
    })
    expect(securityChanges({ review: 1, security: 1 })).toMatchObject({
      next: 'done',
      reason: 'reworks-used-up',
      reworkCounts: { review: 1, security: 1 },
    })
  })

  test('AC-13: a gate stops after the stage facts, and a when gate needs gateStop', () => {
    const stopping = { stage: 'spec', round: 2, checkFixes: 1, reworkCounts: { review: 1 } }
    expect(nextStep(gatePlan, stopping)).toEqual({
      next: 'human',
      reason: 'gate',
      round: 2,
      checkFixes: 1,
      reworkCounts: { review: 1 },
      gate: { stage: 'spec', ask: 'Approve this stage?' },
    })
    const when = customPlan(
      'spec',
      {
        spec: { worker: 'spec-writer', gate: { when: 'the spec changes the public API', ask: 'Ship this spec?' }, next: 'build' },
        build: { worker: 'builder', next: 'human' },
      },
      { 'spec-writer': { kind: 'spec-writer' }, builder: { kind: 'builder' } },
    )
    const facts = { stage: 'spec', round: 1, checkFixes: 0, reworkCounts: {} }
    expect(nextStep(when, { ...facts, gateStop: true })).toMatchObject({
      next: 'human',
      reason: 'gate',
      gate: { stage: 'spec', ask: 'Ship this spec?' },
    })
    expect(nextStep(when, { ...facts, gateStop: false })).toMatchObject({ next: 'build', reason: 'spec-ready' })
    expect(nextStep(when, facts)).toEqual({ error: 'fact gateStop must be true or false' })
  })

  test('AC-14: a gate opens with approve and closes with rework, keeping counters and landing guards', () => {
    const gated = customPlan(
      'build',
      {
        build: { worker: 'builder', next: 'review' },
        review: {
          workers: ['code-reviewer'],
          maxReworks: 2,
          gate: { ask: 'Approve the review?' },
          next: { changes: 'build', pass: 'land' },
        },
      },
      { builder: { kind: 'builder' }, 'code-reviewer': { kind: 'reviewer' } },
    )
    const changes = {
      stage: 'review',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 0 },
      reviews: { code: 'CHANGES' },
    }
    expect(nextStep(gated, changes)).toMatchObject({
      next: 'human',
      reason: 'gate',
      gate: { stage: 'review', ask: 'Approve the review?' },
    })
    expect(nextStep(gated, { ...changes, gateAnswer: 'rework' })).toMatchObject({
      next: 'review',
      reason: 'gate-rework',
      reworkCounts: { review: 0 },
    })
    expect(nextStep(gated, { ...changes, gateAnswer: 'approve' })).toMatchObject({
      next: 'build',
      reason: 'changes',
      reworkCounts: { review: 1 },
    })
    const pass = {
      stage: 'review',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 1 },
      reviews: { code: 'PASS' },
      gateAnswer: 'approve',
      decision: 'APPROVE',
      ...landingGuardFacts,
    }
    expect(nextStep(gated, pass)).toMatchObject({ next: 'land', reason: 'reviews-passed' })
    const { decision: _, ...noApproval } = pass
    expect(nextStep(gated, noApproval)).toMatchObject({ next: 'human', reason: 'no-approval' })
  })

  test('AC-15: landing without an approver APPROVE waits for a person at every level; guards still stop', () => {
    const passFacts = {
      stage: 'review',
      round: 1,
      checkFixes: 0,
      reworkCounts: { review: 0 },
      reviews: { code: 'PASS' },
      ...landingGuardFacts,
    }
    for (const autonomy of [1, 2, 3, 4, 5])
      expect(nextStep(lightPlan, { ...passFacts, autonomy })).toMatchObject({ next: 'human', reason: 'no-approval' })
    // A direct route from review to land with no approver in the plan still waits for a person.
    expect(nextStep(lightPlan, passFacts)).toMatchObject({ next: 'human', reason: 'no-approval' })

    const customApprover = customPlan(
      'approve',
      {
        approve: { worker: 'approver', next: { approve: 'land', escalate: 'human' } },
      },
      { approver: { kind: 'approver' } },
    )
    const approveFacts2 = {
      stage: 'approve',
      round: 1,
      checkFixes: 0,
      reworkCounts: {},
      decision: 'APPROVE',
      ...landingGuardFacts,
    }
    for (const autonomy of [2, 3, 4, 5])
      expect(nextStep(customApprover, { ...approveFacts2, autonomy })).toMatchObject({ next: 'land', reason: 'approved' })
    expect(nextStep(customApprover, { ...approveFacts2, autonomy: 1 })).toMatchObject({ next: 'human', reason: 'autonomy-guard' })
    expect(nextStep(customApprover, { ...approveFacts2, guardedPaths: true })).toMatchObject({
      next: 'human',
      reason: 'autonomy-guard',
    })
    expect(nextStep(customApprover, { ...approveFacts2, testsChanges: true })).toMatchObject({
      next: 'human',
      reason: 'tests-removed',
    })
    expect(nextStep(customApprover, { ...approveFacts2, conflictRework: true })).toMatchObject({
      next: 'human',
      reason: 'conflict-rework',
    })
    expect(nextStep(customApprover, { ...approveFacts2, decision: 'ESCALATE' })).toMatchObject({
      next: 'human',
      reason: 'escalated',
    })
    // A person's /factory approve after a build still proceeds to land.
    expect(
      nextStep(customApprover, {
        stage: 'command:approve',
        round: 1,
        checkFixes: 0,
        reworkCounts: {},
        stoppedAtSpec: false,
        hasBuild: true,
      }),
    ).toMatchObject({ next: 'land', reason: 'human-approved' })
  })
})

describe('054 AC-1: the station key in a custom plan', () => {
  test('planFromFactory keeps station, planFromSettings has none, parsePlan accepts and validates it', () => {
    const p = planFromFactory({
      reviewers: [],
      workers: { builder: { kind: 'builder' }, reviewer: { kind: 'reviewer' } },
      stages: {
        build: { worker: 'builder', station: 'review', next: 'review' },
        review: { workers: ['reviewer'], station: 'approve', maxReworks: 1, next: { changes: 'build', pass: 'land' } },
      },
    })
    expect(p.stages.build.station).toBe('review')
    expect(p.stages.review.station).toBe('approve')
    expect(planFromSettings({}).stages.review.station).toBeUndefined()
    expect(parsePlan(JSON.stringify(p))).toEqual({ plan: p })

    // An old plan with no station stays valid.
    const old = JSON.parse(JSON.stringify(p))
    delete old.stages.build.station
    delete old.stages.review.station
    expect('plan' in parsePlan(JSON.stringify(old))).toBe(true)

    const edit = (change: (p: any) => void) => {
      const x = JSON.parse(JSON.stringify(p))
      change(x)
      return parsePlan(JSON.stringify(x)) as { plan?: StagePlan; error?: string }
    }
    for (const bad of ['hiddenvalue', 3, '', null]) {
      const r = edit((x) => (x.stages.build.station = bad))
      expect(r.plan).toBeUndefined()
      expect(r.error).toContain('plan.json')
      expect(r.error).toContain('stages.build.station must be one of: spec, build, review, approve')
      if (typeof bad === 'string' && bad !== '') expect(r.error).not.toContain(bad)
    }
    const unknown = edit((x) => (x.stages.build.secret = 1))
    expect(unknown.plan).toBeUndefined()
    expect(unknown.error).toContain('stages.build.secret')
  })
})

describe('055: the optional review scenarios fact', () => {
  test('scenarios FAIL routes like reviewer CHANGES once and wins over verify at 0 reworks', () => {
    const counters = { round: 1, reworksLeft: 2, checkFixes: 0 }
    const allReviews = { security: 'PASS', ux: 'PASS', ui: 'PASS', code: 'PASS' }
    const plan = planFromSettings({})
    expect(nextStep(plan, { stage: 'review', ...counters, scenarios: 'FAIL' })).toMatchObject({
      next: 'build',
      reason: 'changes',
      reworksLeft: 1,
    })
    expect(nextStep(plan, { stage: 'review', ...counters, scenarios: 'FAIL', verify: 'FAIL' })).toMatchObject({
      next: 'build',
      reason: 'changes',
      reworksLeft: 1,
    })
    expect(
      nextStep(plan, { stage: 'review', ...counters, reworksLeft: 1, scenarios: 'FAIL', verify: 'FAIL' }),
    ).toMatchObject({ next: 'build', reason: 'changes', reworksLeft: 0 })
    for (const verify of [undefined, 'FAIL', 'PASS', 'UNKNOWN']) {
      expect(
        nextStep(plan, {
          stage: 'review',
          ...counters,
          reworksLeft: 0,
          scenarios: 'FAIL',
          ...(verify ? { verify } : {}),
          reviews: allReviews,
        }),
      ).toMatchObject({ next: 'human', reason: 'scenarios-failed', reworksLeft: 0 })
    }
  })

  test('PASS, UNKNOWN and absent use reviews; bad values error; custom plans reject scenarios', () => {
    const counters = { round: 1, reworksLeft: 2, checkFixes: 0 }
    const allReviews = { security: 'PASS', ux: 'PASS', ui: 'PASS', code: 'PASS' }
    const plan = planFromSettings({})
    for (const scenarios of [undefined, 'PASS', 'UNKNOWN'] as const) {
      expect(
        nextStep(plan, { stage: 'review', ...counters, reviews: allReviews, ...(scenarios ? { scenarios } : {}) }),
      ).toMatchObject({ next: 'approve', reason: 'reviews-passed' })
      expect(
        nextStep(plan, {
          stage: 'review',
          ...counters,
          reviews: { ...allReviews, code: 'CHANGES' },
          ...(scenarios ? { scenarios } : {}),
        }),
      ).toMatchObject({ next: 'build', reason: 'changes', reworksLeft: 1 })
    }
    expect(nextStep(plan, { stage: 'review', ...counters, verify: 'FAIL', scenarios: 'PASS' })).toMatchObject({
      next: 'build',
      reason: 'changes',
      reworksLeft: 1,
    })
    expect(nextStep(plan, { stage: 'review', ...counters, scenarios: 'maybe', reviews: allReviews })).toEqual({
      error: 'fact scenarios must be one of: PASS, FAIL, UNKNOWN',
    })
    const custom = planFromSettings({})
    custom.start = 'review'
    expect(
      nextStep(custom, {
        stage: 'review',
        round: 1,
        checkFixes: 0,
        reworkCounts: { review: 0 },
        scenarios: 'PASS',
        reviews: { code: 'PASS', security: 'PASS', ux: 'PASS', ui: 'PASS' },
      }),
    ).toEqual({ error: 'fact scenarios is not known' })
    expect([...REASONS]).toContain('scenarios-failed')
    expect([...HUMAN_REASONS]).toContain('scenarios-failed')
  })
})

describe('053: verifier worker and the optional review verify fact', () => {
  test('new built-in plans include workers.verifier; an older plan.json without it stays valid', () => {
    expect(planFromSettings({}).workers.verifier).toEqual({ kind: 'verifier' })
    expect(planFromFactory({ reviewers: ['code-reviewer'], workers: {}, model: 'opus' }).workers.verifier).toEqual({
      kind: 'verifier',
      model: 'opus',
    })
    const old = JSON.parse(JSON.stringify(planFromSettings({})))
    delete old.workers.verifier
    expect(parsePlan(JSON.stringify(old))).toEqual({ plan: old })
  })

  test('FAIL routes like reviewer CHANGES without reviews; PASS/UNKNOWN use reviews; custom plans reject verify', () => {
    expect(nextStep(plan, { stage: 'review', ...counters, verify: 'FAIL' })).toMatchObject({
      next: 'build',
      reason: 'changes',
      reworksLeft: 1,
    })
    expect(nextStep(plan, { stage: 'review', ...counters, reworksLeft: 0, verify: 'FAIL' })).toMatchObject({
      next: 'approve',
      reason: 'reworks-used-up',
    })
    for (const verify of ['PASS', 'UNKNOWN']) {
      expect(nextStep(plan, { stage: 'review', ...counters, verify, reviews: allReviews })).toMatchObject({
        next: 'approve',
        reason: 'reviews-passed',
      })
    }
    expect(nextStep(plan, { stage: 'review', ...counters, verify: 'maybe', reviews: allReviews })).toEqual({
      error: 'fact verify must be one of: PASS, FAIL, UNKNOWN',
    })
    expect(nextStep(lightPlan, { stage: 'review', round: 1, checkFixes: 0, reworkCounts: { review: 0 }, verify: 'PASS', reviews: { code: 'PASS' } })).toEqual({
      error: 'fact verify is not known',
    })
  })
})


describe('060: the retro worker in new and old plans', () => {
  test('new built-in plans include workers.retro; an older plan.json without it stays valid', () => {
    expect(planFromSettings({}).workers.retro).toEqual({ kind: 'retro' })
    expect(planFromFactory({ reviewers: ['code-reviewer'], workers: {}, model: 'opus' }).workers.retro).toEqual({
      kind: 'retro',
      model: 'opus',
    })
    const withAgent = planFromSettings({ agents: { retro: { command: 'codex {promptFile}', timeoutMin: 10 } } })
    expect(withAgent.workers.retro).toEqual({ kind: 'retro', command: 'codex {promptFile}', timeoutMin: 10 })
    const old = JSON.parse(JSON.stringify(planFromSettings({})))
    delete old.workers.retro
    expect(parsePlan(JSON.stringify(old))).toEqual({ plan: old })
  })
})


describe('061: the scorer worker in new and old plans', () => {
  test('new built-in plans include workers.scorer; an older plan.json without it stays valid', () => {
    expect(planFromSettings({}).workers.scorer).toEqual({ kind: 'scorer' })
    expect(planFromFactory({ reviewers: ['code-reviewer'], workers: {}, model: 'opus' }).workers.scorer).toEqual({
      kind: 'scorer',
      model: 'opus',
    })
    const withAgent = planFromSettings({ agents: { scorer: { command: 'codex {promptFile}', timeoutMin: 10 } } })
    expect(withAgent.workers.scorer).toEqual({ kind: 'scorer', command: 'codex {promptFile}', timeoutMin: 10 })
    const old = JSON.parse(JSON.stringify(planFromSettings({})))
    delete old.workers.scorer
    expect(parsePlan(JSON.stringify(old))).toEqual({ plan: old })
  })
})

describe('008: landing an approved job', () => {
  const customFacts = { round: 1, checkFixes: 0, reworkCounts: { review: 0 } }

  test('no facts reach land without an approval, with other code, a guard set, or without a passed review', () => {
    const options: [string, unknown[]][] = [
      ['stage', ['land:merge', 'land:resolve', 'land:review']],
      ['approval', ['human', 'approver', 'none', undefined]],
      ['changed', [true, false, undefined]],
      ['autonomy', [1, 3, undefined]],
      ['merge', ['clean', 'conflict', undefined]],
      ['resolved', [true, false, undefined]],
      ['resolution', ['done', 'unfinished', undefined]],
      ['testsChanges', [true, false, undefined]],
      ['guardedPaths', [true, false, undefined]],
      ['checks', [[0], [1], undefined]],
      ['resolutionReview', ['PASS', 'CHANGES', undefined]],
    ]
    let landed = 0
    const wrong: unknown[] = []
    const walk = (at: number, f: Record<string, unknown>): void => {
      if (at < options.length) {
        const [key, values] = options[at]!
        for (const v of values) walk(at + 1, v === undefined ? f : { ...f, [key]: v })
        return
      }
      const approved = f.changed === false && (f.approval === 'human' ? f.autonomy !== undefined : f.approval === 'approver' && f.autonomy === 3)
      const guarded = f.testsChanges === true || f.guardedPaths === true || f.resolution === 'unfinished' || f.resolutionReview === 'CHANGES'
      const ready =
        f.stage === 'land:merge'
          ? f.merge === 'clean'
          : f.stage === 'land:review' && f.testsChanges === false && f.guardedPaths === false && f.resolutionReview === 'PASS'
      for (const [p, more] of [[plan, counters], [gatePlan, customFacts]] as const) {
        const r = nextStep(p, { ...more, ...f })
        const lands = 'next' in r && r.next === 'land'
        if (lands) landed++
        if (lands !== (approved && !guarded && ready)) wrong.push([f, r])
      }
    }
    walk(0, {})
    expect(wrong.slice(0, 3)).toEqual([])
    expect(landed).toBeGreaterThan(0)
  }, 60_000)

  test('missing and malformed facts are errors that name the fact', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ stage: 'land:merge', changed: false, autonomy: 3, merge: 'clean' }, 'approval'],
      [{ stage: 'land:merge', approval: 'human', autonomy: 3, merge: 'clean' }, 'changed'],
      [{ stage: 'land:merge', approval: 'human', changed: false, merge: 'clean' }, 'autonomy'],
      [{ stage: 'land:merge', ...landOk }, 'merge'],
      [{ stage: 'land:merge', ...landOk, merge: 'conflict' }, 'resolved'],
      [{ stage: 'land:merge', ...landOk, approval: 'none', merge: 'yes' }, 'merge'],
      [{ stage: 'land:merge', ...landOk, approval: 'APPROVE' }, 'approval'],
      [{ stage: 'land:merge', ...landOk, changed: 'false' }, 'changed'],
      [{ stage: 'land:resolve', ...landOk, ...guardsOk, checks: [0] }, 'resolution'],
      [{ ...resolveOk }, 'checks'],
      [{ ...resolveOk, testsChanges: undefined, checks: [0] }, 'testsChanges'],
      [{ ...reviewOk }, 'resolutionReview'],
      [{ ...reviewOk, resolutionReview: 'pass' }, 'resolutionReview'],
      [{ ...reviewOk, resolutionReview: 'PASS', extra: 1 }, 'extra'],
      [{ stage: 'land:merge', ...landOk, merge: 'clean', baseChecks: [0] }, 'baseChecks'],
    ]
    for (const [facts, name] of cases)
      for (const [p, more] of [[plan, counters], [gatePlan, customFacts]] as const) {
        const r = nextStep(p, { ...more, ...facts })
        expect([name, 'error' in r && r.error.includes(name)]).toEqual([name, true])
      }
    // The landing facts mean nothing to another stage.
    for (const key of ['approval', 'changed', 'merge', 'resolved', 'resolution', 'resolutionReview'])
      expect(nextStep(plan, { ...approveFacts, [key]: true })).toEqual({ error: expect.stringContaining(`fact ${key} is only for a landing stage`) })
  })

  test('the reviewer: the code reviewer, else the first one of the plan, else the built-in', () => {
    const facts = { ...resolveOk, checks: [0] }
    const of = (p: StagePlan, more: object) => (nextStep(p, { ...more, ...facts }) as { reviewer?: string }).reviewer
    expect(of(plan, counters)).toBe('code-reviewer')
    expect(of(custom, counters)).toBe('security-reviewer')
    expect(of(twoLoopPlan, { round: 1, checkFixes: 0, reworkCounts: { review: 0, security: 0 } })).toBe('code-reviewer')
    const none = customPlan('build', { build: { worker: 'builder', next: 'land' } }, { builder: { kind: 'builder' } })
    expect(of(none, { round: 1, checkFixes: 0, reworkCounts: {} })).toBe('code-reviewer')
  })
})
