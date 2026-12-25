// Intakes: the schedule, the file, the backlog items it adds and the two script commands.
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { addIntakeItems, countIntakeItems, dueTime, intakeText, nextTime, parseIntake, parseSchedule, readIntakes } from '../src/intake'
import { DEFAULT_PATHS } from '../src/layout'

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min)
const cron = (text: string) => parseSchedule(text)!

describe('schedule', () => {
  test('refuses what is not a five-field expression', () => {
    for (const bad of ['', '10:00', '0 10 * *', '0 10 * * * *', '60 1 * * *', '0 24 * * *', '0 0 0 * *', '0 0 * 13 *', '0 0 * * 8', '5-1 * * * *', '*/0 * * * *', '@daily', 7, undefined]) {
      expect(parseSchedule(bad)).toBeUndefined()
    }
  })

  test('the next time: daily, weekdays, steps, Sunday as 7 and either day field', () => {
    const next = (text: string, now: Date) => nextTime(cron(text), now)
    expect(next('0 10 * * *', at(2026, 12, 22, 9, 59))).toEqual(at(2026, 12, 22, 10))
    expect(next('0 10 * * *', at(2026, 12, 22, 10))).toEqual(at(2026, 12, 23, 10))
    // 2026-12-25 is a Friday.
    expect(next('30 8 * * 1-5', at(2026, 12, 25, 9))).toEqual(at(2026, 12, 28, 8, 30))
    expect(next('*/20 * * * *', at(2026, 12, 22, 9, 41))).toEqual(at(2026, 12, 22, 10, 0))
    expect(next('0 0 * * 7', at(2026, 12, 22))).toEqual(at(2026, 12, 27))
    expect(next('0 0 1 * 1', at(2026, 12, 29))).toEqual(at(2027, 1, 1))
    expect(next('0 0 29 2 *', at(2026, 12, 22))).toEqual(at(2028, 2, 29))
    expect(next('0 0 31 2 *', at(2026, 12, 22))).toBeUndefined()
  })

  test('missed times count as one, and a time runs once', () => {
    const daily = cron('0 10 * * *')
    expect(dueTime(daily, at(2026, 12, 18, 12), at(2026, 12, 22, 14))).toEqual(at(2026, 12, 22, 10))
    expect(dueTime(daily, at(2026, 12, 21, 12), at(2026, 12, 22, 9))).toBeUndefined()
    expect(dueTime(daily, at(2026, 12, 21, 9), at(2026, 12, 22, 9))).toEqual(at(2026, 12, 21, 10))
    expect(dueTime(daily, at(2026, 12, 22, 10), at(2026, 12, 22, 10, 1))).toBeUndefined()
    expect(dueTime(daily, at(2026, 12, 22, 9, 59), at(2026, 12, 22, 10))).toEqual(at(2026, 12, 22, 10))
  })
})

const FILE = '---\nschedule: 0 10 * * * # every day\nmodel: opus\n---\nReview it.\n'

describe('intake.md', () => {
  test('parses with its defaults, and names every problem', () => {
    expect(parseIntake('review', FILE)).toEqual({
      problems: [],
      intake: { name: 'review', schedule: '0 10 * * *', to: 'ideas', model: 'opus', maxItems: 5, enabled: true, prompt: 'Review it.' },
    })
    const bad = parseIntake('Re view', '---\nschedule: daily\nto: done\nmodel: gpt\nmaxItems: 0\nenabled: 1\nsentry: x\n---\n')
    expect(bad.intake).toBeUndefined()
    expect(bad.problems).toHaveLength(8)
    expect(parseIntake('a', '---\nschedule: [\n---\nx').problems[0]).toContain('not valid YAML')
    expect(parseIntake('a', '---\nschedule: x\n').problems[0]).toContain('never closed')
    expect(parseIntake('a', 'only a prompt').problems[0]).toContain('schedule')
  })

  test('accepts Claude and OpenCode models, and refuses anything else', () => {
    for (const model of [
      'opus',
      'sonnet',
      'haiku',
      'fable',
      'claude-opus-4-5-20251101',
      'opencode-go/deepseek-v4.1-flash',
      'opencode-go/kimi-k3.1-pro',
      'anthropic/claude-sonnet-4#high',
    ]) {
      const result = parseIntake('review', `---\nschedule: 0 10 * * *\nmodel: ${JSON.stringify(model)}\n---\nLook.\n`)
      expect(result.problems).toEqual([])
      expect(result.intake?.model).toBe(model)
    }
    for (const model of ['gpt-4', 'opencode-go/', '/deepseek', 'open code/model', 'opus/']) {
      const result = parseIntake('review', `---\nschedule: 0 10 * * *\nmodel: ${JSON.stringify(model)}\n---\nLook.\n`)
      expect(result.intake).toBeUndefined()
      expect(result.problems).toEqual([
        `model must be opus, sonnet, haiku, fable, a full model id such as claude-… or an OpenCode provider/model id such as opencode-go/deepseek-v4.1-flash`,
      ])
    }
  })

  test('writes values that read back the same, and keeps comments', () => {
    const values = { schedule: '*/5 * * * 1-5', to: 'ready' as const, maxItems: 3, enabled: false, prompt: 'Look: "here"\n---\n# and there' }
    for (const old of [undefined, FILE, 'just text', '---\nschedule: [\n---\nx']) {
      const text = intakeText(old, values)
      expect(parseIntake('a', text)).toEqual({ problems: [], intake: { name: 'a', ...values } })
    }
    const same = parseIntake('a', FILE).intake!
    expect(intakeText(FILE, same)).toContain('schedule: 0 10 * * * # every day\nmodel: opus\n')
  })
})

const BACKLOG = '# Backlog\n\n- [x] Fix login → 001-fix\n- [ ] Add a page\n\n## Ideas\n\n- [ ] Dark mode\n'
const review = { name: 'review', to: 'ideas' as const, maxItems: 2 }

describe('adding items', () => {
  test('adds to Ideas or to the end of the queue, marked with where they came from', () => {
    const items = { items: [{ title: 'Close the file', details: ['- src/a.ts:3 leaks', 'Acceptance: it closes'] }] }
    const ideas = addIntakeItems(BACKLOG, review, items)
    expect(ideas).toMatchObject({ added: ['Close the file'], skipped: [] })
    expect((ideas as { text: string }).text).toBe(
      `${BACKLOG}- [ ] Close the file\n  - src/a.ts:3 leaks\n  - Acceptance: it closes\n  - intake: review\n`,
    )
    const ready = addIntakeItems(BACKLOG, { ...review, to: 'ready' }, items) as { text: string }
    expect(ready.text.indexOf('Close the file')).toBeLessThan(ready.text.indexOf('## Ideas'))
    expect(countIntakeItems(ready.text, 'review')).toBe(1)
    expect(countIntakeItems(ready.text, 'other')).toBe(0)
  })

  test('skips known titles, too many and bad ones, and keeps text from posing as structure', () => {
    const result = addIntakeItems(BACKLOG, review, {
      items: [
        { title: 'fix  LOGIN' },
        { title: 'dark mode' },
        { title: 'One\n- [ ] Two → 009-x', details: ['mission: big', 'After: 1', 'a\n## Ideas\n- [ ] b'] },
        { title: 'Three' },
        { title: 'three' },
        { title: 'Four' },
        { title: '' },
        { title: 'Five', details: [1] },
      ],
    }) as { text: string; added: string[]; skipped: { reason: string }[] }
    expect(result.added).toEqual(['One - [ ] Two -> 009-x', 'Three'])
    expect(result.skipped.map((s) => s.reason)).toEqual(['duplicate', 'duplicate', 'duplicate', 'limit', 'invalid', 'invalid'])
    expect(result.text).toBe(
      `${BACKLOG}- [ ] One - [ ] Two -> 009-x\n  - a ## Ideas - [ ] b\n  - intake: review\n- [ ] Three\n  - intake: review\n`,
    )
    expect(addIntakeItems(BACKLOG, review, [])).toHaveProperty('error')
  })
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'intake-'))
  dirs.push(root)
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}
const script = join(import.meta.dir, '../../core/claude/skills/factory/scripts/factory.cjs')
const run = (input: string, ...args: string[]) =>
  spawnSync('node', [script, ...args], { input, encoding: 'utf8', env: { PATH: process.env.PATH } })

describe('the script', () => {
  test('prints an intake and adds its items to the backlog', () => {
    const root = repo({ 'factory/intakes/review/intake.md': FILE, 'factory/backlog.md': BACKLOG })
    expect(JSON.parse(run('', 'intake', 'review', root).stdout)).toMatchObject({ to: 'ideas', model: 'opus', prompt: 'Review it.' })
    const added = run('{"items":[{"title":"New"},{"title":"Dark mode"}]}', 'intake-add', 'review', root)
    expect(JSON.parse(added.stdout)).toEqual({ added: ['New'], skipped: [{ title: 'Dark mode', reason: 'duplicate' }] })
    expect(readFileSync(join(root, 'factory/backlog.md'), 'utf8')).toBe(`${BACKLOG}- [ ] New\n  - intake: review\n`)
  })

  test('fails with the reason and writes nothing', () => {
    const root = repo({ 'factory/intakes/bad/intake.md': 'x', 'factory/intakes/ok/intake.md': FILE, 'factory/backlog.md': BACKLOG })
    expect(run('', 'intake', 'bad', root)).toMatchObject({ status: 1, stdout: '' })
    expect(run('', 'intake', 'none', root).stderr).toContain('does not exist')
    expect(run('', 'intake', '../bad', root).stderr).toContain('the name must be')
    expect(run('not json', 'intake-add', 'ok', root).status).toBe(1)
    expect(readFileSync(join(root, 'factory/backlog.md'), 'utf8')).toBe(BACKLOG)
  })

  test('a linked intake is not followed', () => {
    const root = repo({ 'other/intake.md': FILE, 'factory/intakes/a/intake.md': FILE })
    symlinkSync(join(root, 'other'), join(root, 'factory/intakes/b'))
    expect(readIntakes(root, DEFAULT_PATHS).map((i) => [i.name, i.intake !== undefined])).toEqual([['a', true], ['b', false]])
  })
})

test('both skills describe the intake', () => {
  for (const harness of ['claude', 'opencode']) {
    const skill = readFileSync(join(import.meta.dir, `../../core/${harness}/skills/factory/SKILL.md`), 'utf8')
    expect(skill).toContain('\n## Intake\n')
    expect(skill).toContain("factory.cjs' intake-add '<name>'")
    expect(skill).toContain('- `/factory intake <name>`')
  }
})
