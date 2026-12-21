import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  formatAcceptanceProblem,
  parseAcceptanceCriteria,
  parseAcceptanceEvidence,
  traceAcceptance,
} from '../src/acceptance'

const root = join(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')

const SPEC = `# Example

AC-90: outside the section — Prove: ignored

## Acceptance criteria

AC-1: The first outcome — Prove: \`bun test first.test.ts\` passes
AC-2: The second outcome, with punctuation: yes — Prove: A person observes "done" — exactly once

## Test plan

AC-3: an example in another section — Prove: ignored
`

const BUILD = `# Build

## Acceptance evidence

AC-2: Files: src/second.ts, test/second.test.ts — Evidence: Observed "done" — exactly once
AC-1: Files: src/first.ts — Evidence: \`bun test first.test.ts\`: 1 pass, 0 fail

## Notes for reviewers

AC-4: Files: ignored.ts — Evidence: ignored
`

describe('numbered acceptance criteria', () => {
  test('parses and joins a complete fixture in criterion source order', () => {
    const parsed = parseAcceptanceCriteria(SPEC)
    expect(parsed.problems).toEqual([])
    expect(parsed.criteria).toEqual([
      { id: 'AC-1', outcome: 'The first outcome', proof: '`bun test first.test.ts` passes' },
      {
        id: 'AC-2',
        outcome: 'The second outcome, with punctuation: yes',
        proof: 'A person observes "done" — exactly once',
      },
    ])
    expect(parseAcceptanceEvidence(BUILD)).toEqual({
      evidence: [
        {
          id: 'AC-2',
          files: 'src/second.ts, test/second.test.ts',
          evidence: 'Observed "done" — exactly once',
        },
        { id: 'AC-1', files: 'src/first.ts', evidence: '`bun test first.test.ts`: 1 pass, 0 fail' },
      ],
      problems: [],
    })
    expect(traceAcceptance(SPEC, BUILD)).toEqual({
      criteria: parsed.criteria,
      evidence: parseAcceptanceEvidence(BUILD).evidence,
      rows: [
        {
          id: 'AC-1',
          outcome: 'The first outcome',
          proof: '`bun test first.test.ts` passes',
          files: 'src/first.ts',
          evidence: '`bun test first.test.ts`: 1 pass, 0 fail',
        },
        {
          id: 'AC-2',
          outcome: 'The second outcome, with punctuation: yes',
          proof: 'A person observes "done" — exactly once',
          files: 'src/second.ts, test/second.test.ts',
          evidence: 'Observed "done" — exactly once',
        },
      ],
      problems: [],
    })
  })

  test('supports CRLF and only the exact section, stopping at a higher-level heading', () => {
    const spec = [
      '### Acceptance criteria',
      'AC-8: wrong heading level — Prove: ignored',
      '## Acceptance criteria ',
      'AC-1: one — Prove: npm test',
      '### Details',
      'prose, not a criterion',
      '# Next',
      '## Acceptance criteria',
      'AC-2: a later section — Prove: ignored',
    ].join('\r\n')
    const build = '## Acceptance evidence\r\nAC-1: Files: src/a.ts — Evidence: npm test passed\r\n'
    expect(traceAcceptance(spec, build).rows).toEqual([
      { id: 'AC-1', outcome: 'one', proof: 'npm test', files: 'src/a.ts', evidence: 'npm test passed' },
    ])
  })

  test.each([
    ['a legacy bullet', '## Acceptance criteria\n- Make it work'],
    ['legacy prose', '## Acceptance criteria\nEvery criterion can be tested.'],
    ['an old AC1 line', '## Acceptance criteria\nAC1: Make it work'],
    ['an empty section', '## Acceptance criteria\n\n## Test plan'],
    ['a missing section', '# Spec\n\n## Test plan\n- npm test'],
  ])('%s produces no new criteria or diagnostics', (_name, spec) => {
    expect(traceAcceptance(spec)).toEqual({ criteria: [], evidence: [], rows: [], problems: [] })
  })

  test('a legacy spec with a legacy build stays empty', () => {
    const build = '## Acceptance criteria\n- AC1: ✅ npm test\n\n## Notes\nAll good.'
    expect(traceAcceptance('## Acceptance criteria\n- Old outcome', build).problems).toEqual([])
  })

  test('a criterion without a complete evidence row gets a source diagnostic', () => {
    const trace = traceAcceptance(SPEC, '## Acceptance evidence\nAC-1: Files: src/a.ts — Evidence: passed')
    expect(trace.rows[0]).toMatchObject({ id: 'AC-1', files: 'src/a.ts', evidence: 'passed' })
    expect(trace.rows[1]).toEqual({
      id: 'AC-2',
      outcome: 'The second outcome, with punctuation: yes',
      proof: 'A person observes "done" — exactly once',
    })
    expect(trace.problems).toEqual([
      { source: 'spec', line: 8, id: 'AC-2', message: 'no complete evidence row' },
    ])
    expect(formatAcceptanceProblem(trace.problems[0]!)).toBe('spec.md:8: AC-2: no complete evidence row')
  })

  test('evidence for an unknown id is reported at its build line', () => {
    const build = BUILD.replace(
      '\n\n## Notes for reviewers',
      '\nAC-9: Files: src/nope.ts — Evidence: not run\n\n## Notes for reviewers',
    )
    const trace = traceAcceptance(SPEC, build)
    expect(trace.problems).toContainEqual({
      source: 'build',
      line: 7,
      id: 'AC-9',
      message: 'evidence for unknown criterion',
    })
  })

  test('duplicate criterion and evidence ids keep source rows and report each duplicate', () => {
    const spec = '## Acceptance criteria\nAC-1: first — Prove: one\nAC-1: second — Prove: two'
    const build = [
      '## Acceptance evidence',
      'AC-1: Files: first.ts — Evidence: one passed',
      'AC-1: Files: second.ts — Evidence: two passed',
    ].join('\n')
    const trace = traceAcceptance(spec, build)
    expect(trace.rows).toEqual([
      { id: 'AC-1', outcome: 'first', proof: 'one', files: 'first.ts', evidence: 'one passed' },
      { id: 'AC-1', outcome: 'second', proof: 'two', files: 'first.ts', evidence: 'one passed' },
    ])
    expect(trace.problems).toEqual([
      { source: 'spec', line: 3, id: 'AC-1', message: 'duplicate criterion id' },
      { source: 'build', line: 3, id: 'AC-1', message: 'duplicate evidence id' },
    ])
  })

  test.each([
    ['missing proof delimiter', 'AC-1: outcome', 'malformed criterion syntax'],
    ['empty outcome', 'AC-1:  — Prove: npm test', 'empty outcome'],
    ['empty proof', 'AC-1: outcome — Prove: ', 'empty proof'],
    ['bad id', 'AC-one: outcome — Prove: npm test', 'malformed criterion syntax'],
    ['a bullet attempting the new form', '- AC-1: outcome — Prove: npm test', 'malformed criterion syntax'],
  ])('a bad criterion: %s', (_name, line, message) => {
    const trace = traceAcceptance(`## Acceptance criteria\n${line}`)
    expect(trace.rows).toEqual([])
    expect(trace.problems).toHaveLength(1)
    expect(trace.problems[0]).toMatchObject({ source: 'spec', line: 2, message })
    expect(trace.problems[0]!.id).toBe(line.startsWith('AC-1') ? 'AC-1' : undefined)
  })

  test.each([
    ['missing evidence delimiter', 'AC-1: Files: src/a.ts', 'malformed evidence syntax'],
    ['empty files', 'AC-1: Files:  — Evidence: passed', 'empty files'],
    ['empty evidence', 'AC-1: Files: src/a.ts — Evidence: ', 'empty evidence'],
    ['bad id', 'AC-one: Files: src/a.ts — Evidence: passed', 'malformed evidence syntax'],
  ])('a bad evidence row: %s', (_name, line, message) => {
    const trace = traceAcceptance(SPEC, `## Acceptance evidence\n${line}`)
    expect(trace.problems).toContainEqual(expect.objectContaining({ source: 'build', line: 2, message }))
    expect(trace.problems.filter(p => p.source === 'spec')).toHaveLength(2)
  })

  test('diagnostics have deterministic source/line ordering and parsing never throws', () => {
    const spec = '## Acceptance criteria\nAC-2: two — Prove: two\nnonsense\nAC-1 broken\nAC-1: one — Prove: one'
    const build = '## Acceptance evidence\nAC-9 broken\nAC-9: Files: x — Evidence: y'
    const first = traceAcceptance(spec, build)
    const second = traceAcceptance(spec, build)
    expect(first).toEqual(second)
    expect(first.problems.map(formatAcceptanceProblem)).toEqual([
      'spec.md:2: AC-2: no complete evidence row',
      'spec.md:4: AC-1: malformed criterion syntax',
      'spec.md:5: AC-1: no complete evidence row',
      'build.md:2: AC-9: malformed evidence syntax',
      'build.md:3: AC-9: evidence for unknown criterion',
    ])
  })

  test('the shared parser is string-only and has no VSCode, Node or DOM dependency', () => {
    const source = read('src/acceptance.ts')
    expect(source).not.toMatch(/from\s+['"](?:vscode|node:|fs|path)/)
    expect(source).not.toMatch(/\b(?:document|window|require|process)\b/)
  })
})

describe('acceptance contract in both harnesses (047)', () => {
  const harnesses = ['../core/claude', '../core/opencode']
  const criterionLine = 'AC-1: <outcome> — Prove: <test command, check or concrete observation>'
  const evidenceLine =
    'AC-1: Files: <comma-separated changed repo files> — Evidence: <test command, check or concrete observation and its result>'

  test('spec-writers require unique sequential numbered outcomes and prefer automated proofs', () => {
    for (const harness of harnesses) {
      const source = read(`${harness}/agents/spec-writer.md`)
      expect(source).toContain('unique, sequential `AC-<number>` ids')
      expect(source).toContain(criterionLine)
      expect(source).toContain(
        'Prefer an automated repo test or check; use a concrete observation only when automation cannot prove the outcome.',
      )
      expect(source).not.toContain('numbered `AC1`, `AC2`')
    }
  })

  test('builders map every criterion and refresh the map after rework and checks fixes', () => {
    for (const harness of harnesses) {
      const source = read(`${harness}/agents/builder.md`)
      expect(source).toContain('## Acceptance evidence')
      expect(source).toContain(evidenceLine)
      expect(source).toContain('Name every AC id')
      expect(source).toContain('files actually changed for it')
      expect(source).toContain('evidence actually run or observed')
      expect(source).toContain('refresh it after every rework or checks fix')
      expect(source).toContain('legacy spec without numbered criteria')
    }
  })

  test('all eight reviewers block missing or weak evidence and exempt legacy specs', () => {
    for (const harness of harnesses) {
      for (const kind of ['security', 'ux', 'ui', 'code']) {
        const source = read(`${harness}/agents/${kind}-reviewer.md`)
        expect(source).toContain('## Acceptance evidence')
        expect(source).toContain('missing evidence row')
        expect(source).toContain('unknown or duplicate id')
        expect(source).toContain('does not actually support the outcome')
        expect(source).toContain('VERDICT: CHANGES')
        expect(source).toContain("Do not trust the builder's claim")
        expect(source).toContain('legacy spec without numbered criteria')
        expect(source).toContain('never use CHANGES merely because')
      }
    }
  })

  test('both approvers preserve the exact ids written by the spec', () => {
    for (const harness of harnesses) {
      const source = read(`${harness}/agents/approver.md`)
      expect(source).toContain("Preserve the spec's exact AC ids")
      expect(source).toContain('- AC-1: <met | not met>')
      expect(source).toContain('- AC-2: <met | not met>')
    }
  })
})
