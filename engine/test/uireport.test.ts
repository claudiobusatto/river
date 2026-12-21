// Factory job 059-objective-ui-evidence: the pure UI evidence parser, exception matcher, gate and formatter, plus the
// README and prompt/skill text that documents the flow.
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  a11yWaived,
  changesLine,
  consoleErrorWaived,
  formatDiffPercent,
  notTakenLine,
  parseAllowedUiExceptions,
  parseUiReport,
  screenLines,
  uiChecksStatus,
  uiNotTakenReason,
  type A11yIssue,
  type UiScreen,
} from '../src/uireport'

const read = (path: string) => readFileSync(join(import.meta.dir, '..', path), 'utf8')
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()
const belowFrontmatter = (text: string) => text.slice(text.indexOf('\n---\n', 4))
const report = (screens: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 1, screens, ...extra })
const scan = (consoleErrors: string[] = [], a11y: unknown[] = []) => ({ consoleErrors, a11y })
const issue = (rule: string, impact: A11yIssue['impact'], selector: string): A11yIssue => ({ rule, impact, selector })

describe('AC1: parseUiReport validates and derives per-screen evidence', () => {
  const text = report([
    {
      slug: 'home',
      url: '/',
      before: scan(['TypeError: x is undefined'], [issue('color-contrast', 'serious', 'h1.title')]),
      after: scan(
        ['TypeError: x is undefined', 'TypeError: y is undefined'],
        [issue('color-contrast', 'serious', 'h1.title'), issue('label', 'critical', 'input#q')],
      ),
      diffPercent: 12.5,
    },
  ])
  test('valid report with both sides computes counts, new issues and diff', () => {
    const parsed = parseUiReport(text, ['home'], undefined)
    expect(parsed.problems).toEqual([])
    expect(parsed.notTaken).toBeUndefined()
    expect(parsed.gate).toEqual({
      outcome: 'changes',
      changes: ['home: 1 new console error', 'home: 1 new serious or critical a11y violation'],
    })
    expect(parsed.screens).toEqual([
      {
        slug: 'home',
        url: '/',
        consoleErrors: 2,
        seriousA11y: 2,
        newConsoleErrors: 1,
        newSeriousA11y: 1,
        diffPercent: 12.5,
        hasAfter: true,
      },
    ])
  })
  test('one-sided screens: optional url and diffPercent, before-only has zero new issues', () => {
    const parsed = parseUiReport(
      report([
        { slug: 'old', before: scan(['error'], [issue('label', 'serious', 'input')]) },
        { slug: 'new', after: scan([], [issue('label', 'minor', 'a')]), diffPercent: 0 },
      ]),
      ['old', 'new'],
      '',
    )
    expect(parsed.problems).toEqual([])
    expect(parsed.gate.outcome).toBe('pass')
    expect(parsed.screens.map((s) => [s.slug, s.consoleErrors, s.seriousA11y, s.newConsoleErrors, s.newSeriousA11y, s.hasAfter])).toEqual([
      ['new', 0, 0, 0, 0, true],
      ['old', 1, 1, 0, 0, false],
    ])
    expect(parsed.screens.find((s) => s.slug === 'old')?.url).toBeUndefined()
  })
  test('a report in another screen order comes back sorted by slug', () => {
    const parsed = parseUiReport(
      report([
        { slug: 'zebra', after: scan() },
        { slug: 'alpha', after: scan() },
      ]),
      ['zebra', 'alpha'],
      undefined,
    )
    expect(parsed.screens.map((s) => s.slug)).toEqual(['alpha', 'zebra'])
  })
})

describe('AC2: missing, invalid and partial reports are not taken, never pass', () => {
  test('missing or empty report', () => {
    for (const text of [undefined, '', '   \n']) {
      const parsed = parseUiReport(text, ['home'], undefined)
      expect(parsed.notTaken).toBe('report.json is missing')
      expect(parsed.problems).toEqual(['report.json is missing'])
      expect(parsed.gate).toEqual({ outcome: 'not_taken', changes: [] })
      expect(parsed.screens).toEqual([])
    }
  })
  test('invalid JSON', () => {
    const parsed = parseUiReport('{not json', ['home'], undefined)
    expect(parsed.notTaken).toBe('report.json is not valid JSON')
    expect(parsed.problems).toEqual(['report.json is not valid JSON'])
    expect(parsed.gate.outcome).toBe('not_taken')
  })
  test('no shots is skip even with a report or no report', () => {
    expect(parseUiReport(undefined, [], undefined).gate.outcome).toBe('skip')
    const withReport = parseUiReport(report([{ slug: 'home', after: scan() }]), [], undefined)
    expect(withReport.gate.outcome).toBe('skip')
    expect(withReport.screens).toEqual([])
  })
  test('wrong version, shape and invalid fields are structural problems without echoing text', () => {
    const secret = 'SECRET-<b>value'
    const cases: [string, string][] = [
      [JSON.stringify({ version: 2, screens: [] }), 'version must be 1'],
      [JSON.stringify({ version: '1', screens: [] }), 'version must be 1'],
      [JSON.stringify([]), 'report must be an object'],
      [JSON.stringify({ version: 1, screens: {} }), 'screens must be an array'],
      [report(['x']), 'screens[0] must be an object'],
      [report([{ slug: secret, after: scan() }]), 'screens[0].slug is invalid'],
      [report([{ slug: 'Bad', after: scan() }]), 'screens[0].slug is invalid'],
      [report([{ slug: 'home', url: '', after: scan() }]), 'screens[0].url is invalid'],
      [report([{ slug: 'home' }]), 'screens[0] must have before or after'],
      [report([{ slug: 'home', before: 'x' }]), 'screens[0].before must be an object'],
      [report([{ slug: 'home', after: { consoleErrors: 'x', a11y: [] } }]), 'screens[0].after.consoleErrors must be an array of strings'],
      [report([{ slug: 'home', after: scan([secret + ' '.repeat(2000)]) }]), 'screens[0].after.consoleErrors[0] must be a non-empty string'],
      [report([{ slug: 'home', after: scan([''], []) }]), 'screens[0].after.consoleErrors[0] must be a non-empty string'],
      [report([{ slug: 'home', after: { consoleErrors: [], a11y: 'x' } }]), 'screens[0].after.a11y must be an array'],
      [report([{ slug: 'home', after: scan([], ['x']) }]), 'screens[0].after.a11y[0] must be an object'],
      [report([{ slug: 'home', after: scan([], [{ rule: 'rule', impact: secret, selector: 'a' }]) }]), 'screens[0].after.a11y[0].impact is invalid'],
      [report([{ slug: 'home', after: scan([], [{ rule: 'rule', impact: 'fatal', selector: 'a' }]) }]), 'screens[0].after.a11y[0].impact is invalid'],
      [report([{ slug: 'home', after: scan([], [issue('', 'serious', 'a')]) }]), 'screens[0].after.a11y[0].rule is invalid'],
      [report([{ slug: 'home', after: scan([], [issue('rule', 'serious', '')]) }]), 'screens[0].after.a11y[0].selector is invalid'],
      [report([{ slug: 'home', before: scan(), after: scan() }]), 'screens[0].diffPercent is required when before and after are present'],
      [report([{ slug: 'home', after: scan(), diffPercent: 101 }]), 'screens[0].diffPercent must be a number from 0 to 100'],
      [report([{ slug: 'home', after: scan(), diffPercent: -1 }]), 'screens[0].diffPercent must be a number from 0 to 100'],
      [report([{ slug: 'home', after: scan(), diffPercent: '12' }]), 'screens[0].diffPercent must be a number from 0 to 100'],
      [
        report([
          { slug: 'home', after: scan() },
          { slug: 'home', after: scan() },
        ]),
        'screens[1].slug is duplicated',
      ],
    ]
    for (const [text, problem] of cases) {
      const parsed = parseUiReport(text, ['home'], undefined)
      expect(parsed.notTaken).toBe(problem)
      expect(parsed.problems[0]).toBe(problem)
      expect(parsed.gate.outcome).toBe('not_taken')
      for (const p of parsed.problems) expect(p).not.toContain(secret)
    }
  })
  test('valid screens still parse when another screen is invalid', () => {
    const parsed = parseUiReport(
      report([
        { slug: 'home', after: scan(['x']) },
        { slug: 'Bad', after: scan() },
      ]),
      ['home'],
      undefined,
    )
    expect(parsed.notTaken).toBe('screens[1].slug is invalid')
    expect(parsed.screens.map((s) => s.slug)).toEqual(['home'])
  })
  test('partial screens both directions', () => {
    const missingEntry = parseUiReport(report([{ slug: 'home', after: scan(['x']) }]), ['home', 'checkout'], undefined)
    expect(missingEntry.notTaken).toBe('no report entry for checkout')
    expect(missingEntry.problems).toEqual(['no report entry for checkout'])
    expect(missingEntry.gate.outcome).toBe('not_taken')
    expect(missingEntry.screens.map((s) => s.slug)).toEqual(['home'])

    const missingShot = parseUiReport(
      report([
        { slug: 'home', after: scan(['x']) },
        { slug: 'gone', after: scan() },
      ]),
      ['home'],
      undefined,
    )
    expect(missingShot.notTaken).toBe('no screenshots for gone')
    expect(missingShot.gate.outcome).toBe('not_taken')
    expect(missingShot.screens.map((s) => s.slug)).toEqual(['gone', 'home'])
  })
  test('never throws on odd input', () => {
    for (const value of [undefined, '', 'null', 'true', '[]', '{}', '{"version":1}', '{"version":1,"screens":null}']) {
      expect(() => parseUiReport(value, ['home'], value)).not.toThrow()
    }
    expect(() => parseUiReport(report([{ slug: 'home', after: scan() }]), ['../evil', 'home'], undefined)).not.toThrow()
  })
})

describe('AC3: gate, exceptions and formatting', () => {
  const newIssues = report([
    {
      slug: 'home',
      before: scan(['old'], [issue('color-contrast', 'serious', 'h1'), issue('label', 'minor', 'i')]),
      after: scan(
        ['old', 'new1', 'new2'],
        [
          issue('color-contrast', 'serious', 'h1'),
          issue('label', 'moderate', 'i'),
          issue('label', 'critical', 'input#q'),
          issue('image-alt', 'serious', 'img'),
        ],
      ),
      diffPercent: 5,
    },
  ])
  test('new console errors and new serious or critical a11y issues yield sorted deterministic reasons', () => {
    const parsed = parseUiReport(newIssues, ['home'], undefined)
    expect(parsed.gate).toEqual({
      outcome: 'changes',
      changes: ['home: 2 new console errors', 'home: 2 new serious or critical a11y violations'],
    })
    const withSecond = parseUiReport(
      report([
        { slug: 'z', after: scan(['x'], [issue('r', 'serious', 's')]), before: scan(), diffPercent: 0 },
        { slug: 'a', after: scan(['x'], []), before: scan(), diffPercent: 0 },
      ]),
      ['z', 'a'],
      undefined,
    )
    expect(withSecond.gate.changes).toEqual([
      'a: 1 new console error',
      'z: 1 new console error',
      'z: 1 new serious or critical a11y violation',
    ])
  })
  test('pre-existing issues and new minor or moderate violations pass', () => {
    const parsed = parseUiReport(
      report([
        {
          slug: 'home',
          before: scan(['old'], [issue('label', 'critical', 'x')]),
          after: scan(['old'], [issue('label', 'critical', 'x'), issue('image-alt', 'minor', 'a'), issue('label', 'moderate', 'b')]),
          diffPercent: 1,
        },
      ]),
      ['home'],
      undefined,
    )
    expect(parsed.gate).toEqual({ outcome: 'pass', changes: [] })
  })
  test('parseAllowedUiExceptions reads only the first exact H2, CRLF, blank lines and bullets', () => {
    const spec =
      '# Spec\r\n\r\n## Allowed UI exceptions\r\n\r\n- home: console error "boom" is expected\r\n* home: a11y color-contrast on .x waived\r\n+ plain line\r\n\r\n## Other\r\n- not an exception\r\n'
    expect(parseAllowedUiExceptions(spec)).toEqual([
      'home: console error "boom" is expected',
      'home: a11y color-contrast on .x waived',
      'plain line',
    ])
    expect(parseAllowedUiExceptions(undefined)).toEqual([])
    expect(parseAllowedUiExceptions('## Allowed UI exception\n- x')).toEqual([])
    expect(
      parseAllowedUiExceptions('## Allowed UI exceptions\n- first\n## Allowed UI exceptions\n- second\n'),
    ).toEqual(['first'])
  })
  test('console error waiver matches slug token and literal trimmed text, case-sensitively', () => {
    const lines = ['- home: console error "Failed to load resource: 404" is expected from the fixture server']
    expect(consoleErrorWaived('home', 'Failed to load resource: 404', lines)).toBe(true)
    expect(consoleErrorWaived('home', '  Failed to load resource: 404  ', lines)).toBe(true)
    expect(consoleErrorWaived('home', 'Failed to load resource: 404!', lines)).toBe(false)
    expect(consoleErrorWaived('home', 'failed to load resource: 404', lines)).toBe(false)
    expect(consoleErrorWaived('home-page', 'Failed to load resource: 404', lines)).toBe(false)
    expect(consoleErrorWaived('hom', 'Failed to load resource: 404', ['- home: Failed to load resource: 404'])).toBe(false)
    expect(consoleErrorWaived('home', 'Failed to load resource: 404', ['- home-2: Failed to load resource: 404'])).toBe(false)
    expect(consoleErrorWaived('home', '', ['- home: x'])).toBe(false)
  })
  test('a11y waiver matches slug token, rule token and literal selector, case-sensitively', () => {
    const lines = ['- home: a11y color-contrast on .hero-title is waived for this design']
    expect(a11yWaived('home', issue('color-contrast', 'serious', '.hero-title'), lines)).toBe(true)
    expect(a11yWaived('home', issue('color-contrast', 'critical', '.hero-title'), lines)).toBe(true)
    expect(a11yWaived('home', issue('color-contrast-x', 'serious', '.hero-title'), lines)).toBe(false)
    expect(a11yWaived('home', issue('color', 'serious', '.hero-title'), lines)).toBe(false)
    expect(a11yWaived('home', issue('color', 'serious', 'color-contrast .hero-title'), ['- home: color-contrast .hero-title'])).toBe(false)
    expect(a11yWaived('home', issue('color-contrast', 'serious', 'color-contrast .hero-title'), ['- home: color-contrast .hero-title'])).toBe(true)
    expect(a11yWaived('home', issue('Color-contrast', 'serious', '.hero-title'), lines)).toBe(false)
    expect(a11yWaived('home', issue('color-contrast', 'serious', '.Hero-title'), lines)).toBe(false)
    expect(a11yWaived('home2', issue('color-contrast', 'serious', '.hero-title'), lines)).toBe(false)
  })
  test('exceptions in spec.md waive only matching issues; the rest still changes', () => {
    const spec = [
      '## Allowed UI exceptions',
      '- home: console error "new1" is expected from the fixture server',
      '- home: a11y color-contrast on .hero is waived for this design',
    ].join('\n')
    const text = report([
      {
        slug: 'home',
        before: scan([], []),
        after: scan(['new1', 'new2'], [issue('color-contrast', 'serious', '.hero'), issue('label', 'critical', '#q')]),
        diffPercent: 0,
      },
    ])
    const parsed = parseUiReport(text, ['home'], spec)
    expect(parsed.gate).toEqual({
      outcome: 'changes',
      changes: ['home: 1 new console error', 'home: 1 new serious or critical a11y violation'],
    })
    const allWaived = parseUiReport(
      text,
      ['home'],
      `${spec}\n- home: console error "new2" is expected\n- home: a11y label on #q is waived\n`,
    )
    expect(allWaived.gate).toEqual({ outcome: 'pass', changes: [] })
  })
  test('uiChecksStatus parses the three statuses and ignores anything else', () => {
    expect(uiChecksStatus('\n  taken  \n\n- home: console errors 0')).toEqual({ status: 'taken' })
    expect(uiChecksStatus('none: no UI files changed')).toEqual({ status: 'none', reason: 'no UI files changed' })
    expect(uiChecksStatus('not taken: playwright is missing\n- home: 0')).toEqual({
      status: 'not taken',
      reason: 'playwright is missing',
    })
    for (const s of [undefined, '', 'Taken', 'taken: yes', 'not taken', 'not taken:', 'Looks good\nnot taken: x'])
      expect(uiChecksStatus(s)).toBeUndefined()
  })
  test('uiNotTakenReason prefers a review not taken reason, else the parser reason', () => {
    const parsed = { notTaken: 'report.json is missing' }
    expect(uiNotTakenReason(parsed, { status: 'not taken', reason: 'no browser' })).toBe('no browser')
    expect(uiNotTakenReason(parsed, { status: 'taken' })).toBe('report.json is missing')
    expect(uiNotTakenReason({}, { status: 'taken' })).toBeUndefined()
    expect(uiNotTakenReason({}, { status: 'not taken', reason: 'missing modules' })).toBe('missing modules')
  })
  test('formatting helpers', () => {
    expect(formatDiffPercent(undefined)).toBe('–')
    expect(formatDiffPercent(0)).toBe('0%')
    expect(formatDiffPercent(12.5)).toBe('12.5%')
    expect(formatDiffPercent(12.34)).toBe('12.3%')
    const after: UiScreen = {
      slug: 'home',
      consoleErrors: 2,
      seriousA11y: 1,
      newConsoleErrors: 0,
      newSeriousA11y: 0,
      diffPercent: 12.5,
      hasAfter: true,
    }
    expect(screenLines(after)).toEqual(['Console errors: 2 · Serious or critical a11y: 1 · Visual diff: 12.5%'])
    expect(screenLines({ ...after, diffPercent: 0 })).toEqual([
      'Console errors: 2 · Serious or critical a11y: 1 · Visual diff: 0%',
    ])
    expect(screenLines({ ...after, diffPercent: undefined })).toEqual([
      'Console errors: 2 · Serious or critical a11y: 1 · Visual diff: –',
    ])
    expect(screenLines({ ...after, hasAfter: false })).toEqual([
      'On main only · Console errors: 2 · Serious or critical a11y: 1',
    ])
    expect(notTakenLine('report.json is missing')).toBe('UI checks not taken: report.json is missing')
    expect(changesLine(['home: 1 new console error', 'home: 1 new serious or critical a11y violation'])).toBe(
      'ui CHANGES: home: 1 new console error; home: 1 new serious or critical a11y violation',
    )
  })
})

describe('AC1: src/uireport.ts stays pure', () => {
  test('no vscode or node import, only ./backlogview allowed', () => {
    const source = read('src/uireport.ts')
    expect(source).not.toMatch(/from ['"](vscode|node:[^'"]*)['"]/)
    expect([...source.matchAll(/from '([^']+)'/g)].map((m) => m[1])).toEqual([])
    expect(source).not.toMatch(/\brequire\(/)
  })
})

describe('AC7: ui-reviewer prompts and contract rules', () => {
  const claude = read('../core/claude/agents/ui-reviewer.md')
  const section = (text: string, heading: string) => {
    const start = text.indexOf(`\n${heading}\n`)
    if (start < 0) return ''
    const rest = text.slice(start + heading.length + 2)
    const end = rest.search(/\n## /)
    return end < 0 ? rest : rest.slice(0, end)
  }
  test('the two copies match below the frontmatter', () => {
    expect(belowFrontmatter(read('../core/opencode/agents/ui-reviewer.md'))).toBe(belowFrontmatter(claude))
  })
  test('existing Screenshots rules stay and step 5 runs the UI checks before cleanup', () => {
    const s = flat(section(claude, '## Screenshots'))
    for (const phrase of [
      'Install nothing',
      'Clean up, always',
      'not taken: the preview does not run with container isolation',
      'While the preview is still up, after saving the images and before cleanup, run the UI checks',
    ])
      expect(s).toContain(phrase)
  })
  test('the UI checks section gives the command, both sides and failure handling', () => {
    const s = flat(section(claude, '## UI checks'))
    for (const phrase of [
      `echo '{"side":"before","port":<port>,"screens":[{"slug":"home","path":"/"}]}' | node '<this skill's base directory>/scripts/factory.cjs' ui-checks '<id>' '<N>' '<repo root>'`,
      '"side":"after"',
      'factory/jobs/<id>/round-<N>/shots/report.json',
      'install nothing, open only the local preview',
      'keep the images, write no report',
      'not taken: <reason>',
      'missing modules, browser cannot start, a page fails',
    ])
      expect(s).toContain(phrase)
  })
  test('Protocol and What to look at pin the UI checks section and the blocker rule', () => {
    // Protocol is the last section and its format block holds `## UI checks` inside a code fence.
    const protocol = flat(claude.slice(claude.indexOf('\n## Protocol\n')))
    for (const phrase of [
      '## UI checks',
      '<taken | none: <why> | not taken: <reason>>',
      'console errors <n>, serious or critical a11y <m>, visual diff <percent>%',
      'no screenshots to check',
      'Write the `## Screenshots` section and the `## UI checks` section in every case',
    ])
      expect(protocol).toContain(phrase)
    const what = flat(section(claude, '## What to look at'))
    for (const phrase of [
      'new console error or a new `serious` or `critical` axe-core violation not present on main',
      '`[blocker]` requiring `VERDICT: CHANGES`',
      '`## Allowed UI exceptions`',
      'Pre-existing console errors and violations, and new `minor` or `moderate` violations, are not blockers',
      'Missing checks when there are screenshots are never a pass',
    ])
      expect(what).toContain(phrase)
  })
})

describe('AC8: both SKILL.md copies document the UI evidence flow', () => {
  for (const file of ['../core/claude/skills/factory/SKILL.md', '../core/opencode/skills/factory/SKILL.md']) {
    test(file, () => {
      const skill = read(file)
      const files = flat(skill.slice(skill.indexOf('\n## Files\n'), skill.indexOf('\n## Agents\n')))
      expect(files).toContain('factory/jobs/<id>/round-<N>/shots/report.json')
      expect(files).toContain('`ui-report` prints the newest ui round')
      expect(files).toContain('`ui-checks` runs the browser checks')
      const evidence = flat(skill.slice(skill.indexOf('\n## UI evidence\n')))
      for (const phrase of [
        '"version": 1',
        '"diffPercent": 12.5',
        '`taken`, `none: <why>` (no screenshots to check) or `not taken: <reason>`',
        'ui-checks',
        'ui-report',
        '{ "round", "outcome", "notTaken"?, "problems", "changes", "screens" }',
        'new serious or critical a11y violations',
        '`## Allowed UI exceptions`',
        'not preceded or followed by `[a-z0-9-]`',
        '`[A-Za-z0-9_-]`',
        'exact selector as a literal substring',
        '`skip` is the legacy and no-UI path',
        'legacy',
        'read-only',
      ]) {
        expect(evidence).toContain(phrase)
      }
      const loop = flat(skill.slice(skill.indexOf('\n## Running a job\n'), skill.indexOf('\n## Merge to main\n')))
      expect(loop).toContain('Also give the ui-reviewer the absolute path of `round-<N>/shots/`')
      expect(loop).toContain('ui-report')
      expect(loop).toContain('`reviews.ui` is `CHANGES`')
      expect(loop).toContain('even when `review-ui.md` says PASS')
      expect(loop).toContain('`UI checks not taken: <notTaken>`')
      expect(loop).toContain('<abs path>/round-<N>/shots/report.json')
      expect(loop).toContain('When no reworks are left, the approver sees `ui CHANGES` in `job.json`')
      expect(loop).toContain("keep the review file's verdict")
    })
  }
  test('the two copies keep the same UI evidence section', () => {
    const sec = (file: string) => {
      const t = read(file)
      const a = t.indexOf('\n## UI evidence\n')
      const b = t.indexOf('\n## Test guard\n', a)
      return t.slice(a, b)
    }
    expect(sec('../core/claude/skills/factory/SKILL.md')).toBe(sec('../core/opencode/skills/factory/SKILL.md'))
  })
})
