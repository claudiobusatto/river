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
