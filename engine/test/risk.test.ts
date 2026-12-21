// Factory job 058-score-job-risk: the pure risk scorer, its facts builder, stored-risk normalization, resolution and
// the approver/documentation contracts around it. Pure fixtures only: no network, VSCode or real claude process.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROTECTED_PATHS } from '../src/autonomy'
import { parseJobFile } from '../src/board'
import { DEFAULT_PATHS, type FactoryPaths } from '../src/layout'
import { contractFor } from '../src/contract'
import {
  MAX_RISK_REASON,
  MAX_RISK_REASONS,
  approverMayApprove,
  isTestFile,
  maxRiskForLevel,
  normalizeRisk,
  parseNumstatInput,
  resolveRisk,
  riskFactsFromSnapshot,
  riskFromSnapshot,
  scoreRisk,
  type RiskFacts,
} from '../src/risk'

const root = join(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
const OK = { command: 'npm test', exitCode: 0 }

const low: RiskFacts = {
  changedPaths: ['src/feature.ts'],
  linesChanged: 12,
  testsChanged: 0,
  reworks: 0,
  checkFixes: 0,
  checks: [OK],
  reviews: ['PASS'],
  verifier: { fail: 0, unknown: false },
  scenarios: { fail: 0, unknown: false },
  findings: { blocker: 0, major: 0 },
  alwaysEscalate: [],
}

const score = (patch: Partial<RiskFacts>) => scoreRisk({ ...low, ...patch })

describe('AC-1: pure scoreRisk and the fixed risk table', () => {
  test('no forbidden imports in src/risk.ts', () => {
    const src = read('src/risk.ts')
    expect(src).not.toMatch(/from ['"]vscode['"]/)
    expect(src).not.toMatch(/from ['"]node:/)
    expect(src).not.toMatch(/from ['"](node:)?(fs|child_process|http|https|net|yaml)['"]/)
    expect(src).not.toMatch(/import ['"]yaml['"]/)
    expect(src).not.toMatch(/\brequire\(/)
    // only pure sibling value modules
    for (const m of src.matchAll(/from ['"]([^'"]+)['"]/g)) {
      expect(['./autonomy', './layout', './scenarios', './verify']).toContain(m[1])
    }
  })

  test('low baseline', () => {
    expect(scoreRisk(low)).toEqual({ level: 'low', reasons: [] })
  })

  test('line thresholds: 150/151 and 500/501', () => {
    expect(score({ linesChanged: 150 })).toEqual({ level: 'low', reasons: [] })
    expect(score({ linesChanged: 151 })).toEqual({ level: 'medium', reasons: ['151 lines changed'] })
    expect(score({ linesChanged: 500 })).toEqual({ level: 'medium', reasons: ['500 lines changed'] })
    expect(score({ linesChanged: 501 })).toEqual({ level: 'high', reasons: ['501 lines changed'] })
  })

  test('rework rounds 0/1/2 and check fix attempts 0/1/2', () => {
    expect(score({ reworks: 0 }).level).toBe('low')
    expect(score({ reworks: 1 })).toEqual({ level: 'medium', reasons: ['1 rework round'] })
    expect(score({ reworks: 2 })).toEqual({ level: 'high', reasons: ['2 rework rounds'] })
    expect(score({ reworks: 3 })).toEqual({ level: 'high', reasons: ['3 rework rounds'] })
    expect(score({ checkFixes: 0 }).level).toBe('low')
    expect(score({ checkFixes: 1 })).toEqual({ level: 'medium', reasons: ['1 check fix attempt'] })
    expect(score({ checkFixes: 2 })).toEqual({ level: 'high', reasons: ['2 check fix attempts'] })
  })

  test('verifier and scenario failures 0/1/2 and UNKNOWN outcomes', () => {
    expect(score({ verifier: { fail: 0, unknown: false } }).level).toBe('low')
    expect(score({ verifier: { fail: 1, unknown: false } })).toEqual({ level: 'medium', reasons: ['1 verifier failure'] })
    expect(score({ verifier: { fail: 2, unknown: false } })).toEqual({ level: 'high', reasons: ['2 verifier failures'] })
    expect(score({ verifier: { fail: 0, unknown: true } })).toEqual({ level: 'medium', reasons: ['verifier result unknown'] })
    expect(score({ scenarios: { fail: 0, unknown: false } }).level).toBe('low')
    expect(score({ scenarios: { fail: 1, unknown: false } })).toEqual({ level: 'medium', reasons: ['1 scenario failure'] })
    expect(score({ scenarios: { fail: 2, unknown: false } })).toEqual({ level: 'high', reasons: ['2 scenario failures'] })
    expect(score({ scenarios: { fail: 0, unknown: true } })).toEqual({ level: 'medium', reasons: ['scenario result unknown'] })
  })

  test('checks: failed and not run, one reason per check, duplicates de-duplicated', () => {
    expect(score({ checks: [{ command: 'npm test', exitCode: 1 }] })).toEqual({
      level: 'high',
      reasons: ['check failed: npm test'],
    })
    expect(score({ checks: [{ command: 'npm run build', exitCode: null }] })).toEqual({
      level: 'high',
      reasons: ['check not run: npm run build'],
    })
    expect(
      score({
        checks: [
          { command: 'npm test', exitCode: 1 },
          { command: 'npm test', exitCode: 2 },
          { command: 'npm run build', exitCode: null },
        ],
      }),
    ).toEqual({
      level: 'high',
      reasons: ['check failed: npm test', 'check not run: npm run build'],
    })
    expect(score({ checks: [] }).level).toBe('low')
  })

  test('open blocker and major findings, minor ignored; singular and plural wording', () => {
    expect(score({ findings: { blocker: 1, major: 0 } })).toEqual({
      level: 'high',
      reasons: ['1 open blocker finding'],
    })
    expect(score({ findings: { blocker: 2, major: 0 } })).toEqual({
      level: 'high',
      reasons: ['2 open blocker findings'],
    })
    expect(score({ findings: { blocker: 0, major: 1 } })).toEqual({
      level: 'medium',
      reasons: ['1 open major finding'],
    })
    expect(score({ findings: { blocker: 0, major: 3 } })).toEqual({
      level: 'medium',
      reasons: ['3 open major findings'],
    })
    expect(score({ findings: { blocker: 0, major: 0 } }).level).toBe('low')
  })

  test('tests changed, config/dependency paths and reviewer verdicts', () => {
    expect(score({ testsChanged: 1 })).toEqual({ level: 'medium', reasons: ['1 test file changed'] })
    expect(score({ testsChanged: 2 })).toEqual({ level: 'medium', reasons: ['2 test files changed'] })
    for (const path of [
      'tsconfig.json',
      'package-lock.json',
      'vite.config.ts',
      'esbuild.mjs',
      'requirements-dev.txt',
      'Dockerfile',
      'go.mod',
      'config.yml',
    ])
      expect(score({ changedPaths: [path] })).toEqual({
        level: 'medium',
        reasons: ['touches config or dependency files'],
      })
    expect(score({ reviews: ['PASS', 'CHANGES'] })).toEqual({
      level: 'medium',
      reasons: ['not every reviewer approves'],
    })
    expect(score({ reviews: ['PASS', 'PASS'] }).level).toBe('low')
  })

  test('isTestFile recognises test folders and test file names', () => {
    for (const p of [
      'test/risk.test.ts',
      'tests/a.py',
      '__tests__/a.js',
      'spec/a_spec.rb',
      'src/a.test.ts',
      'src/a.spec.js',
      'pkg/a_test.go',
      'pkg/test_a.py',
    ])
      expect(isTestFile(p)).toBe(true)
    for (const p of ['src/author.ts', 'src/sessions.ts', 'media/main.ts', 'src/testing.ts', 'docs/speciman.md'])
      expect(isTestFile(p)).toBe(false)
  })
})

describe('AC-2: unknown and missing facts never lower risk; alwaysEscalate wins', () => {
  const unknownCases: [string, Partial<RiskFacts>, string][] = [
    ['changedPaths', { changedPaths: undefined }, 'unknown: changed files'],
    ['linesChanged', { linesChanged: undefined }, 'unknown: change size'],
    ['testsChanged', { testsChanged: undefined }, 'unknown: tests'],
    ['reworks', { reworks: undefined }, 'unknown: rework rounds'],
    ['checkFixes', { checkFixes: undefined }, 'unknown: check fix attempts'],
    ['checks', { checks: undefined }, 'unknown: checks'],
    ['reviews', { reviews: undefined }, 'unknown: reviews'],
    ['verifier', { verifier: undefined }, 'unknown: verifier result'],
    ['scenarios', { scenarios: undefined }, 'unknown: scenario results'],
    ['findings', { findings: undefined }, 'unknown: findings'],
    ['alwaysEscalate', { alwaysEscalate: undefined }, 'unknown: alwaysEscalate'],
  ]
  test.each(unknownCases)('%s missing floors at medium with its unknown reason', (_name, patch, reason) => {
    const r = score(patch)
    expect(r.level).toBe('medium')
    expect(r.reasons).toContain(reason)
  })

  test('negative and non-finite counts are unknown, never low', () => {
    expect(score({ linesChanged: -1 }).reasons).toContain('unknown: change size')
    expect(score({ linesChanged: Number.NaN }).reasons).toContain('unknown: change size')
    expect(score({ reworks: -2 }).reasons).toContain('unknown: rework rounds')
    expect(score({ testsChanged: Number.POSITIVE_INFINITY }).reasons).toContain('unknown: tests')
    expect(score({ findings: { blocker: -1, major: 0 } }).reasons).toContain('unknown: findings')
  })

  test('explicit 0, [] and empty failure lists mean none, not unknown', () => {
    expect(score({ changedPaths: [], linesChanged: 0, testsChanged: 0, checks: [], reviews: [] }).level).toBe('low')
  })

  test('unknown facts still appear beside a high rule and never drop a high reason', () => {
    const r = scoreRisk({
      changedPaths: ['src/auth/login.ts'],
      alwaysEscalate: ['src/**'],
    })
    expect(r.level).toBe('high')
    expect(r.reasons.slice(0, 2)).toEqual([
      'matches alwaysEscalate: src/auth/login.ts',
      'sensitive path (auth): src/auth/login.ts',
    ])
    for (const reason of [
      'unknown: change size',
      'unknown: tests',
      'unknown: rework rounds',
      'unknown: check fix attempts',
      'unknown: checks',
      'unknown: reviews',
      'unknown: verifier result',
      'unknown: scenario results',
      'unknown: findings',
    ])
      expect(r.reasons).toContain(reason)
  })

  test('alwaysEscalate high even with neutral other facts, first path and more count', () => {
    const r = score({
      changedPaths: ['src/a.ts', 'db/schema.sql', 'other.ts'],
      alwaysEscalate: ['db/', 'src/**'],
    })
    expect(r.level).toBe('high')
    expect(r.reasons[0]).toBe('matches alwaysEscalate: src/a.ts (+1 more)')
  })

  test('unknown changed files with matching glob cannot match but still floors at medium', () => {
    const r = score({ changedPaths: undefined, alwaysEscalate: ['src/**'] })
    expect(r.level).toBe('medium')
    expect(r.reasons).toContain('unknown: changed files')
  })
})

describe('AC-3: built-in sensitive path categories, configured layout and non-sensitive files', () => {
  const sensitive: [string, string][] = [
    ['src/auth/session.ts', 'auth'],
    ['src/oauth/callback.ts', 'auth'],
    ['src/login.ts', 'auth'],
    ['src/passport/local.ts', 'auth'],
    ['src/jwt.ts', 'auth'],
    ['src/permission.ts', 'auth'],
    ['src/payments/stripe.ts', 'payments'],
    ['src/billing/invoice.ts', 'payments'],
    ['src/checkout/cart.ts', 'payments'],
    ['db/migrations/001.sql', 'migrations'],
    ['scripts/migrate.ts', 'migrations'],
    ['src/secrets.ts', 'secrets'],
    ['config/credentials.json', 'secrets'],
    ['.env.local', 'secrets'],
    ['certs/server.pem', 'secrets'],
    ['keys/private.key', 'secrets'],
    ['keys/cert.p12', 'secrets'],
    ['home/id_rsa', 'secrets'],
    ['.github/workflows/ci.yml', 'CI'],
    ['.gitlab-ci.yml', 'CI'],
    ['.circleci/config.yml', 'CI'],
    ['azure-pipelines.yml', 'CI'],
    ['Jenkinsfile', 'CI'],
    ['.buildkite/pipeline.yml', 'CI'],
    ['apps/web/package.json', 'package.json'],
    ['.claude/agents/approver.md', 'protected'],
    ['.opencode/agents/approver.md', 'protected'],
    ['factory/settings.json', 'protected'],
    ['factory/constitution.md', 'protected'],
    ['factory/factory.yaml', 'protected'],
    ['factory/workers/builder/worker.md', 'protected'],
    ['factory/stages/spec.md', 'protected'],
    ['factory/scenarios/signin.md', 'protected'],
  ]
  test.each(sensitive)('%s is a sensitive %s path', (path, kind) => {
    const r = score({ changedPaths: [path] })
    expect(r.level).toBe('high')
    expect(r.reasons).toContain(`sensitive path (${kind}): ${path}`)
  })

  test('one reason per category with the first path and (+N more)', () => {
    const r = score({ changedPaths: ['src/payments/a.ts', 'src/payments/b.ts', 'db/migrations/001.sql'] })
    expect(r.reasons).toEqual([
      'sensitive path (payments): src/payments/a.ts (+1 more)',
      'sensitive path (migrations): db/migrations/001.sql',
    ])
  })

  test('configured layout protected paths are respected', () => {
    const layout: FactoryPaths = {
      ...DEFAULT_PATHS,
      dir: 'tools/factory',
      settings: 'config/factory.json',
      constitution: 'docs/constitution.md',
      factoryYaml: 'config/factory.yaml',
      workers: 'agents/workers',
      stages: 'agents/stages',
      scenarios: 'behaviors',
    }
    for (const path of [
      'config/factory.json',
      'docs/constitution.md',
      'config/factory.yaml',
      'agents/workers/a/worker.md',
      'agents/stages/s.md',
      'behaviors/x.md',
    ]) {
      const r = score({ changedPaths: [path], layout })
      expect(r.level).toBe('high')
      expect(r.reasons[0]).toBe(`sensitive path (protected): ${path}`)
    }
    expect(score({ changedPaths: ['factory/settings.json'], layout }).level).toBe('low')
  })

  test('non-sensitive files are not falsely flagged', () => {
    for (const path of ['media/main.ts', 'src/author.ts', 'src/sessions.ts', 'src/authors.ts', 'src/session.ts'])
      expect(score({ changedPaths: [path] }).level).toBe('low')
  })

  test('alwaysEscalate glob syntax: *, ?, **, trailing /', () => {
    const cases: [string, string, boolean][] = [
      ['src/**', 'src/a.ts', true],
      ['src/*.ts', 'src/a.ts', true],
      ['src/*.ts', 'src/deep/a.ts', false],
      ['src/?.ts', 'src/a.ts', true],
      ['db/', 'db/migrations/1.sql', true],
      ['db/', 'dbx/a.sql', false],
      ['**/secret/**', 'a/b/secret/c.txt', true],
    ]
    for (const [glob, path, match] of cases) {
      const r = score({ changedPaths: [path], alwaysEscalate: [glob] })
      expect([glob, path, r.reasons.some((x) => x.startsWith('matches alwaysEscalate:'))]).toEqual([glob, path, match])
    }
  })
})

describe('AC-4: facts builder from parsed snapshots', () => {
  const SNAP_SPEC = '# Title\n\n## Acceptance criteria\nAC-1: works — Prove: test\n'
  const PASS_VERIFY = 'VERDICT: PASS\nok\nAC-1: PASS — checked\n\n## Gaps\nNone\n'
  const FAIL_VERIFY = 'VERDICT: FAIL\nbad\nAC-1: FAIL — broken\n\n## Gaps\nbroken\n'
  const FAIL_SCENARIO = 'SATISFACTION: 0/1\nsignin: FAIL — no page\n'
  const unknownScenario = 'SATISFACTION: 1/2\nsignin: PASS — ok\nother: UNKNOWN — no browser\n'

  test('builds all facts from a job snapshot, ignoring resolved/dismissed findings and non-tests', () => {
    const facts = riskFactsFromSnapshot({
      job: {
        round: 2,
        history: [{ round: 1, verify: 'PASS' }],
        verify: 'FAIL',
        reviews: { security: 'PASS', code: 'CHANGES' },
        checks: [{ command: 'npm test', exitCode: 1 }, { command: 'npm run build', exitCode: null }],
        checkFixes: 1,
        satisfaction: { passed: 1, total: 2 },
      },
      rounds: [
        { n: 2, verify: FAIL_VERIFY, scenarios: unknownScenario },
        { n: 1, verify: PASS_VERIFY, scenarios: FAIL_SCENARIO },
      ],
      spec: SNAP_SPEC,
      findings: [
        { severity: 'blocker', state: 'resolved' },
        { severity: 'blocker', state: 'dismissed' },
        { severity: 'major', state: 'still_open' },
        { severity: 'minor', state: 'open' },
      ],
      changedFiles: [
        { path: 'src/a.ts', added: 10, removed: 5 },
        { path: 'test/a.test.ts', added: 3, removed: 1 },
        { path: 'logo.png', added: null, removed: null },
      ],
      alwaysEscalate: ['src/**'],
      layout: DEFAULT_PATHS,
    })
    expect(facts.changedPaths).toEqual(['src/a.ts', 'test/a.test.ts', 'logo.png'])
    expect(facts.linesChanged).toBe(19)
    expect(facts.testsChanged).toBe(1)
    expect(facts.reworks).toBe(1)
    expect(facts.checkFixes).toBe(1)
    expect(facts.reviews).toEqual(['PASS', 'CHANGES'])
    expect(facts.verifier).toEqual({ fail: 1, unknown: false })
    expect(facts.scenarios).toEqual({ fail: 1, unknown: true })
    expect(facts.findings).toEqual({ blocker: 0, major: 1 })
    expect(facts.alwaysEscalate).toEqual(['src/**'])
    const scored = scoreRisk(facts)
    expect(scored.level).toBe('high')
    expect(scored.reasons[0]).toBe('matches alwaysEscalate: src/a.ts')
  })

  test('resolved and dismissed findings alone never raise risk, nor do non-test paths', () => {
    const facts = riskFactsFromSnapshot({
      job: {
        round: 1,
        history: [],
        verify: 'PASS',
        reviews: { code: 'PASS' },
        checks: [{ command: 'npm test', exitCode: 0 }],
        checkFixes: 0,
      },
      rounds: [{ n: 1, verify: PASS_VERIFY }],
      spec: SNAP_SPEC,
      findings: [
        { severity: 'blocker', state: 'resolved' },
        { severity: 'major', state: 'dismissed' },
      ],
      changedFiles: [{ path: 'src/a.ts', added: 10, removed: 0 }],
      alwaysEscalate: [],
    })
    expect(facts.findings).toEqual({ blocker: 0, major: 0 })
    expect(facts.testsChanged).toBe(0)
    expect(scoreRisk(facts)).toEqual({ level: 'low', reasons: [] })
  })

  test('legacy snapshots missing every file produce at least medium with unknowns and never throw', () => {
    const facts = riskFactsFromSnapshot({})
    const scored = scoreRisk(facts)
    expect(scored.level).toBe('medium')
    for (const reason of [
      'unknown: changed files',
      'unknown: change size',
      'unknown: tests',
      'unknown: rework rounds',
      'unknown: check fix attempts',
      'unknown: checks',
      'unknown: reviews',
      'unknown: verifier result',
      'unknown: findings',
      'unknown: alwaysEscalate',
    ])
      expect(scored.reasons).toContain(reason)
    expect(riskFromSnapshot({}).level).toBe('medium')
  })

  test('legacy board-only job with no folder or risk data stays safe at medium or higher', () => {
    const legacy = parseJobFile(JSON.stringify({ id: '001-old', stage: 'merged' }), '001-old')!
    expect(legacy.risk).toBeUndefined()
    const r = resolveRisk(legacy.risk, { job: legacy, findings: undefined, changedFiles: undefined, alwaysEscalate: [] })
    expect(r.level).not.toBe('low')
    expect(r.reasons).toContain('unknown: changed files')
    expect(r.reasons).toContain('unknown: checks')
  })

  test('selected scenarios with no report and a round > 1 without history are unknown', () => {
    const noReport = scoreRisk(
      riskFactsFromSnapshot({
        job: { satisfaction: { passed: 0, total: 1 }, round: 1, history: [], reviews: { code: 'PASS' } },
        changedFiles: [],
        alwaysEscalate: [],
      }),
    )
    expect(noReport.level).toBe('medium')
    expect(noReport.reasons).toContain('unknown: scenario results')
    const noHistory = riskFactsFromSnapshot({ job: { round: 3, history: [] } })
    expect(noHistory.reworks).toBeUndefined()
    expect(scoreRisk(noHistory).reasons).toContain('unknown: rework rounds')
  })

  test('the same round recorded in job.json and verify.md counts once', () => {
    const facts = riskFactsFromSnapshot({
      job: { round: 1, history: [{ round: 1, verify: 'FAIL' }], verify: 'FAIL', reviews: { code: 'PASS' } },
      rounds: [{ n: 1, verify: FAIL_VERIFY }],
      spec: SNAP_SPEC,
      changedFiles: [],
      alwaysEscalate: [],
    })
    expect(facts.verifier).toEqual({ fail: 1, unknown: false })
  })

  test('verifier rounds are counted across history and current state', () => {
    const facts = riskFactsFromSnapshot({
      job: { round: 2, history: [{ round: 1, verify: 'FAIL' }], verify: 'FAIL' },
      rounds: [],
      changedFiles: [],
      alwaysEscalate: [],
    })
    expect(facts.verifier).toEqual({ fail: 2, unknown: false })
  })

  test('scenario FAIL rows across reports and UNKNOWN rows', () => {
    const facts = riskFactsFromSnapshot({
      job: { satisfaction: { passed: 0, total: 1 } },
      rounds: [
        { n: 2, scenarios: FAIL_SCENARIO },
        { n: 1, scenarios: FAIL_SCENARIO },
        { n: 3, scenarios: unknownScenario },
      ],
      changedFiles: [],
      alwaysEscalate: [],
    })
    expect(facts.scenarios).toEqual({ fail: 2, unknown: true })
  })

  test('no selected scenarios is explicit neutral, not unknown', () => {
    const facts = riskFactsFromSnapshot({ job: { round: 1, history: [] }, rounds: [], changedFiles: [], alwaysEscalate: [] })
    expect(facts.scenarios).toEqual({ fail: 0, unknown: false })
  })

  test('parseNumstatInput normal, binary, empty and malformed', () => {
    expect(parseNumstatInput('10\t2\tsrc/a.ts\n-\t-\tlogo.png\n')).toEqual([
      { path: 'src/a.ts', added: 10, removed: 2 },
      { path: 'logo.png', added: null, removed: null },
    ])
    expect(parseNumstatInput('')).toBeUndefined()
    expect(parseNumstatInput('   \n\n')).toBeUndefined()
    expect(parseNumstatInput('garbage\n')).toBeUndefined()
    expect(parseNumstatInput('x\t2\tsrc/a.ts\n')).toBeUndefined()
    expect(parseNumstatInput('10\t2\n')).toBeUndefined()
    expect(parseNumstatInput('10\t2\t\n')).toBeUndefined()
    const binary = riskFactsFromSnapshot({
      changedFiles: parseNumstatInput('-\t-\tsrc/auth/auth.ts')!,
      alwaysEscalate: [],
    })
    expect(binary.linesChanged).toBe(0)
    expect(scoreRisk(binary).reasons[0]).toBe('sensitive path (auth): src/auth/auth.ts')
  })
})

describe('AC-5: stored risk normalization and resolution (with AC-10 wiring)', () => {
  test('normalizeRisk keeps valid bounded reasons and drops malformed objects whole', () => {
    expect(normalizeRisk({ level: 'high', reasons: [' one ', 'two', 'one', '', 'x'.repeat(MAX_RISK_REASON + 1), 'a\u0000b'] })).toEqual({
      level: 'high',
      reasons: ['one', 'two'],
    })
    expect(normalizeRisk({ level: 'medium', reasons: [] })).toEqual({ level: 'medium', reasons: [] })
    expect(normalizeRisk({ level: 'high', reasons: [1, 2] })).toEqual({ level: 'high', reasons: [] })
    const many = Array.from({ length: MAX_RISK_REASONS + 5 }, (_, i) => `r${i}`)
    expect(normalizeRisk({ level: 'low', reasons: many })?.reasons).toHaveLength(MAX_RISK_REASONS)
    for (const bad of [
      null,
      undefined,
      true,
      3,
      'high',
      [],
      {},
      { level: 'spicy', reasons: [] },
      { level: 'high' },
      { level: 'high', reasons: 'oops' },
      { level: 'low', reasons: null },
    ])
      expect(normalizeRisk(bad)).toBeUndefined()
  })

  test('resolveRisk uses valid stored risk, and computes fallback when missing or invalid', () => {
    const snapshot = { job: { round: 1, history: [], reviews: { code: 'PASS' }, verify: 'FAIL' }, changedFiles: [], alwaysEscalate: [] }
    expect(resolveRisk({ level: 'low', reasons: [] }, snapshot)).toEqual({ level: 'low', reasons: [] })
    const fallback = resolveRisk({ level: 'spicy', reasons: [] }, snapshot)
    expect(fallback.level).toBe('medium')
    expect(resolveRisk(undefined, snapshot)).toEqual(fallback)
  })

  test('resolveRisk respects an approver-raised decision.md risk, never lowers and never floors from old data', () => {
    const snapshot = { job: { round: 1, history: [], reviews: { code: 'PASS' }, verify: 'FAIL' }, changedFiles: [], alwaysEscalate: [] }
    // Stored low + approver high with evidence: high with the approver's reason.
    expect(
      resolveRisk({ level: 'low', reasons: [] }, { ...snapshot, approverRisk: 'high', approverReasons: ['legacy auth flow'] }),
    ).toEqual({ level: 'high', reasons: ['legacy auth flow'] })
    // Approved with no reasons line (old decision): high with a clear fallback reason.
    expect(resolveRisk({ level: 'low', reasons: [] }, { ...snapshot, approverRisk: 'medium' })).toEqual({
      level: 'medium',
      reasons: ['approver risk: medium'],
    })
    // Stored high + approver low: never lowered.
    expect(resolveRisk({ level: 'high', reasons: ['stored reason'] }, { ...snapshot, approverRisk: 'low' })).toEqual({
      level: 'high',
      reasons: ['stored reason'],
    })
    // Old job without checks: fallback medium floors on unknown data; decision.md low never lowers it.
    const legacy = resolveRisk(undefined, { ...snapshot, approverRisk: 'low' })
    expect(legacy.level).toBe('medium')
    expect(legacy.reasons).toContain('unknown: findings')
    // Higher approver risk still applies on top of a fallback.
    expect(resolveRisk(undefined, { ...snapshot, approverRisk: 'high' }).level).toBe('high')
    expect(resolveRisk({ level: 'low', reasons: [] }, { ...snapshot, approverRisk: 'spicy' }).level).toBe('low')
  })
})

describe('AC-7/AC-8/AC-13: docs, prompts and contract agree', () => {
  test('both SKILL copies run the risk command in step 7 and document stored risk, clearing and Files', () => {
    for (const file of ['../core/claude/skills/factory/SKILL.md', '../core/opencode/skills/factory/SKILL.md']) {
      const text = read(file)
      const step7 = text.slice(text.indexOf('7. **Approve.**'), text.indexOf('8. **Finish.**'))
      expect(step7).toContain("scripts/factory.cjs' risk '<id>' '<repo root>'")
      expect(step7).toContain('git diff --numstat main...factory/<id>')
      expect(step7).toContain('write that object as the')
      expect(step7).toContain('stored risk')
      expect(step7).toContain('level and reasons')
      expect(step7).toContain('decision.md')
      expect(step7).toContain('pull request')
      const jobJson = flat(text.slice(text.indexOf('## job.json'), text.indexOf('## Commit trailers')))
      expect(jobJson).toContain('`risk` is `{ "level": "low|medium|high", "reasons": [...] }`')
      expect(jobJson).toContain('delete any old `risk`')
      const rework = flat(text.slice(text.indexOf('- `/factory rework <job-id> <note>`'), text.indexOf('- `/factory finish')))
      expect(rework).toContain('delete any old `risk`')
      expect(text).toContain('`high-risk`')
      const files = flat(text.slice(text.indexOf('\n## Files\n'), text.indexOf('\n## Agents\n')))
      expect(files).toContain("`risk` prints a job's risk")
      const commands = flat(text.slice(text.indexOf('\n## Commands\n')))
      expect(commands).toContain('risk')
    }
  })

  test('approver prompts and contract state stored risk, high-risk and level caps, and reasons in For you', () => {
    for (const file of ['../core/claude/agents/approver.md', '../core/opencode/agents/approver.md']) {
      const text = read(file)
      const auto = flat(text.slice(text.indexOf('## Autonomy'), text.indexOf('## Do')))
      expect(auto).toContain('Use the stored risk in `job.json`')
      expect(auto).toContain('Never write a lower level than the stored one')
      expect(auto).toContain('Never APPROVE a job whose `risk` is above the level\'s maximum')
      expect(auto).toContain('level 1 approves none, level 2 allows `low` only, levels 3 to 5 allow `low` or `medium`, and `high` is never approved')
      expect(auto).toContain('escalates at every level 1 to 5 with rule `high-risk`')
      expect(auto).toContain('`risk` is `high`: ESCALATE (rule `high-risk`)')
      expect(text).toContain('risk reasons: <the stored risk reasons')
      expect(text).toContain('Old job with no valid stored risk')
      expect(flat(text)).toContain('The `risk` is `high` (rule `high-risk`), or it is above the level\'s maximum')
    }
    const contract = flat(contractFor('approver', 'approver'))
    for (const s of [
      'Use the stored risk in `job.json`',
      'Never APPROVE a job whose `risk` is above the level\'s maximum',
      '`risk` is `high`: ESCALATE (rule `high-risk`)',
      'risk reasons: <the stored risk reasons',
      'level 1 approves none, level 2 allows `low` only, levels 3 to 5 allow `low` or `medium`',
    ])
      expect(contract).toContain(s)
  })

  test('approver gating helper matches the level cap table', () => {
    expect(maxRiskForLevel(1)).toBe('none')
    expect(maxRiskForLevel(2)).toBe('low')
    expect(maxRiskForLevel(3)).toBe('medium')
    expect(maxRiskForLevel(5)).toBe('medium')
    for (const level of [1, 2, 3, 4, 5]) expect(approverMayApprove(level, 'high')).toBe(false)
    expect(approverMayApprove(1, 'low')).toBe(false)
    expect(approverMayApprove(2, 'low')).toBe(true)
    expect(approverMayApprove(2, 'medium')).toBe(false)
    for (const level of [3, 4, 5]) {
      expect(approverMayApprove(level, 'low')).toBe(true)
      expect(approverMayApprove(level, 'medium')).toBe(true)
    }
  })
})
