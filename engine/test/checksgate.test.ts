// Skill, agent and README text for the checks gate and the test guard (factory job 033-checks-decide). The
// orchestrator is the claude (or opencode) CLI following SKILL.md, so these rules can only be pinned down as text.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`)
  if (start < 0) return ''
  const rest = text.slice(start + heading.length + 2)
  const end = rest.search(/\n## /)
  return flat(end < 0 ? rest : rest.slice(0, end))
}

const SKILLS = ['../core/claude/skills/factory/SKILL.md', '../core/opencode/skills/factory/SKILL.md']

describe.each(SKILLS)('%s', path => {
  const skill = read(path)

  test('AC7/AC9: the checks gate runs CHECKS after the build and each rework, records exit codes, caps fixes', () => {
    const gate = section(skill, '## Checks gate')
    expect(gate).not.toBe('')
    for (const phrase of [
      'You run CHECKS yourself',
      'after step 3 (the first build), after each step 6 rework, and after the builder of `/factory rework`',
      'logs/checks.log',
      '"command": "<the command>", "exitCode": <integer or null>',
      '`exitCode` is `null` for a command that did not run because an earlier one failed',
      '`MAX_CHECK_FIXES` (2)',
      'set stage `needs-human` with note `checks failed: <command> exited <code> after 2 fix attempts`',
      "'## Checks fix K'",
      'without skipping or deleting tests',
      'reset to 0 at the start of each `/factory rework` pass',
    ])
      expect(gate).toContain(phrase)
    expect(flat(skill)).toContain('- `MAX_CHECK_FIXES`: 2.')
  })

  test('AC7: steps 3, 6 and /factory rework run the gate', () => {
    const run = section(skill, '## Running a job')
    expect(run).toContain('Then run the checks gate (see `## Checks gate`): its `next` call, with the exit codes, decides whether step 4 starts.')
    expect(run).toContain('then run the checks gate (see `## Checks gate`): its `next` answer starts round N+1')
    const commands = section(skill, '## Commands')
    expect(commands).toContain('run the checks gate (see `## Checks gate`) before the next review round')
    expect(commands).toContain('set `reworksLeft` and `checkFixes` to the counters of the `next` answer')
  })

  test('AC8/AC9: the test guard writes review-tests.md and step 7 stops a job with test findings', () => {
    const guard = section(skill, '## Test guard')
    expect(guard).not.toBe('')
    for (const phrase of [
      '.skip(',
      '.only(',
      '--diff-filter=D',
      'removed test cases',
      'round-<N>/review-tests.md',
      'VERDICT: CHANGES',
      'reviews.tests',
      '## Allowed test changes',
    ])
      expect(guard).toContain(phrase)
    const run = section(skill, '## Running a job')
    expect(run).toContain('Run the test guard (see `## Test guard`) before you spawn the reviewers.')
    // The stop is a row of the table of reasons: `next` answers `tests-removed` for `testsChanges`.
    expect(run).toContain('| `tests-removed` | `tests removed or skipped: see round-<N>/review-tests.md` |')
    expect(run).toContain('"testsChanges":<true')
  })

  test('AC9: job.json describes checks and checkFixes; Files lists the log and review-tests.md; loop shows both', () => {
    const job = section(skill, '## job.json')
    expect(job).toContain('`checks` is written by the checks gate')
    expect(job).toContain('`checkFixes` counts the builder')
    const files = section(skill, '## Files')
    expect(files).toContain('factory/jobs/<id>/logs/checks.log')
    expect(files).toContain('factory/jobs/<id>/round-<N>/review-tests.md')
    // Both are fixed code paths of the build and review stages, named in the loop: a plan cannot edit them.
    expect(section(skill, '## The loop')).toContain('the checks gate, the test guard')
    const run = section(skill, '## Running a job')
    expect(run.indexOf('3. **Build.**')).toBeLessThan(run.indexOf('`## Checks gate`'))
    expect(run.indexOf('`## Checks gate`')).toBeLessThan(run.indexOf('`## Test guard`'))
    expect(run.indexOf('`## Test guard`')).toBeLessThan(run.indexOf('Spawn the reviewers'))
  })
})

test('AC9: both skill copies have the same gate and guard sections', () => {
  const [claude, opencode] = SKILLS.map(read)
  expect(section(opencode, '## Test guard')).toBe(section(claude, '## Test guard'))
  // The gate differs only in how the builder is brought back (SendMessage vs a fresh task subagent).
  const strip = (s: string) => s.replace(/set stage `build`, and .*? Use this message:/, '')
  expect(strip(section(opencode, '## Checks gate'))).toBe(strip(section(claude, '## Checks gate')))
  expect(section(opencode, '## Container isolation')).toBe(section(claude, '## Container isolation'))
})

describe.each(SKILLS)('%s checks gate 001', path => {
  const skill = read(path)
  const gate = section(skill, '## Checks gate')
  const files = section(skill, '## Files')
  const run = section(skill, '## Running a job')
  const container = section(skill, '## Container isolation')

  test('AC-6: reruns CHECKS on the merge base in a throwaway worktree and caches by commit and command', () => {
    for (const phrase of [
      'git -C <worktree> merge-base <base> factory/<id>',
      '`<base>` is the branch the job lands on (`main`, or `baseBranch` from the repo settings)',
      '`factory/jobs/<id>/logs/base-checks.json`',
      'mapping the merge-base commit to an object mapping each original command string to its integer exit code',
      'Before creating a worktree, check the cache for that merge-base commit',
      'If any cached non-zero entry is at an index up to the failed check, the base failed at the first such index',
      'If the cached entry for `C` itself is `0`, the base passed it',
      'Neither cached case reruns a check or creates a worktree',
      'throwaway detached worktree `<worktrees>/<id>-base` at the merge base (remove a stale one first)',
      'run CHECKS from the first command through `C` in order in that worktree',
      'record each non-infra exit code in the cache keyed by that merge-base commit and the original command',
      'stop at the first non-zero',
      'Cached zero entries of earlier checks are still executed while preparing the worktree when a later command must be rerun, so side effects such as installs exist',
      '`logs/base-checks.log`, truncated before each base rerun',
      'Always remove the base worktree with `git worktree remove --force` after the rerun, including on a stop or error',
      'all zeros when the base passed through `C`, ending in the first non-zero exit code when the base failed',
    ])
      expect(gate).toContain(phrase)
    expect(files).toContain('factory/jobs/<id>/logs/base-checks.log')
    expect(files).toContain('factory/jobs/<id>/logs/base-checks.json')
  })

  test('AC-7: classifies only the failed command output and retries an infra failure once before stopping', () => {
    for (const phrase of [
      "node '<this skill's base directory>/scripts/factory.cjs' check-infra <c>",
      'the bytes appended to `logs/checks.log` from where `C` started',
      '{"kind":"missing-tool"|"disk-full"|"network"|null}',
      '"infraRetries": 0',
      'checks-infra-retry',
      'rerun `C` once in the same worktree',
      'With container isolation',
      'retry that exits 0 counts as a pass',
      'record its exit code as 0 in `checks` and continue with the remaining CHECKS',
      '"infraRetries": 1',
      '`infra failure: <command> exited <code> (<kind>) after a retry`',
      '`missing tool`, `disk full` or `network`',
      'without resuming the builder or changing `checkFixes`',
      'A retry that exits non-zero without an infra kind continues as a normal check failure',
      'Base commands follow the same infra classification and one-retry rule as step 3; an infra stop does not cache its result',
    ])
      expect(gate).toContain(phrase)
    expect(run).toContain('| `infra` | `infra failure: <command> exited <code> (<kind>) after a retry` |')
    expect(files).toContain('check-infra')
  })

  test('AC-8: a base failure stops at needs-human without resuming the builder or changing checkFixes', () => {
    for (const phrase of [
      'On `base-broken`: set stage `needs-human` with note `base broken: <command> exited <code> on the merge base`',
      'where `<command>` is the first command that failed on the base',
      'Stop, do not resume the builder and leave `checkFixes` unchanged',
      '`checks` in `job.json` and cache keys always keep the original unwrapped command',
    ])
      expect(gate).toContain(phrase)
    expect(run).toContain('| `base-broken` | `base broken: <command> exited <code> on the merge base` |')
  })

  test('AC-9: container isolation runs base checks only through the sandbox with --worktree', () => {
    expect(container).toContain(
      '`<sandbox> check --root <root> --job <id> --worktree <id>-base` before running there',
    )
    expect(container).toContain(
      "`<sandbox> run --root <root> --job <id> --worktree <id>-base -- '<command>'`",
    )
    expect(container).toContain('`--job <id>` still names and labels the container, so `<sandbox> clean --job <id>` covers the base worktree too')
    expect(container).toContain('Exit code 125 while checking the base worktree is the Docker check failure note, never `base-broken` or `infra`')
    expect(container).toContain('Run base commands only through the sandbox when isolation is on, never on the host')
    expect(gate).toContain('`<sandbox> check --root <root> --job <id> --worktree <id>-base`')
    expect(gate).toContain("`<sandbox> run --root <root> --job <id> --worktree <id>-base -- '<command>'`")
    expect(gate).toContain('Exit 125 while checking the base worktree is the Docker check failure note, never `base-broken` or `infra`')
  })
})

describe('AC10: agents', () => {
  test.each(['../core/claude/agents/builder.md', '../core/opencode/agents/builder.md'])('%s forbids skipping tests', path => {
    const text = flat(read(path))
    expect(text).toContain('Never skip tests')
    expect(text).toContain('or delete test files or test cases to make the checks pass')
    expect(text).toContain("unless the spec's `## Allowed test changes` section names that file")
    expect(text).toContain('## Checks fix <K>')
  })

  test.each(['../core/claude/agents/spec-writer.md', '../core/opencode/agents/spec-writer.md'])(
    '%s describes Allowed test changes',
    path => {
      const text = flat(read(path))
      expect(text).toContain('`## Allowed test changes`: only when the request asks to remove or skip tests')
      expect(text).toContain('Otherwise leave the section out')
    },
  )
})
