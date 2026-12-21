// Docs, port, settings UI and controller wiring for the OpenCode harness (factory job 029-opencode-harness).
import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROLES } from '../src/settings'

const root = join(import.meta.dir, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`)
  if (start < 0) return ''
  const rest = text.slice(start + heading.length + 2)
  const end = rest.search(/\n## /)
  return end < 0 ? rest : rest.slice(0, end)
}

describe('029 AC15: OpenCode port and README', () => {
  test('repo has the command, the skill and all ten agents', () => {
    expect(existsSync(join(root, '../core/opencode', 'commands', 'factory.md'))).toBe(true)
    expect(existsSync(join(root, '../core/opencode', 'skills', 'factory', 'SKILL.md'))).toBe(true)
    for (const role of ROLES) {
      const path = join(root, '../core/opencode', 'agents', `${role}.md`)
      expect(existsSync(path)).toBe(true)
      const frontmatter = read(`../core/opencode/agents/${role}.md`).split('\n---\n')[0]
      expect(frontmatter.startsWith('---\n')).toBe(true)
      expect(frontmatter).toContain('\nmode: subagent')
    }
    const command = read('../core/opencode/commands/factory.md')
    expect(command).toContain('factory')
    expect(command).toContain('SKILL.md')
    expect(command.toLowerCase()).toContain('models')
    expect(command.toLowerCase()).toContain('ignore')
    const skill = read('../core/opencode/skills/factory/SKILL.md')
    expect(skill).not.toContain('.claude/agents')
    expect(skill).toContain('.opencode/agents')
    expect(skill).toContain('opencode --session')
  })
})

describe('043 AC9: both skills have ## Workers', () => {
  for (const dir of ['../core/claude', '../core/opencode']) {
    const skill = read(`${dir}/skills/factory/SKILL.md`)
    const workers = flat(section(skill, '## Workers'))

    test(`${dir}: the section, after Repo settings and before Models`, () => {
      expect(workers).not.toBe('')
      expect(skill.indexOf('\n## Workers\n')).toBeGreaterThan(skill.indexOf('\n## Repo settings\n'))
      expect(skill.indexOf('\n## Workers\n')).toBeLessThan(skill.indexOf('\n## Models\n'))
    })

    test(`${dir}: it says what the spec asks`, () => {
      for (const s of [
        '`stages.review.workers` in the JSON of `job-plan`',
        'Each round sets a `pending` entry in `reviews` for each of them',
        'waits for exactly those',
        '`security`, `ux`, `ui` or `code` for the four built-in ones, and the worker\'s full name for any other, also when it ends in `-reviewer`',
        'factory.cjs\' prompt \'<worker>\' \'<repo root>\'',
        '`<worker>-round-<N>.md`',
        '`## Your task`',
        'Spawn the agent `custom-worker`',
        '1 for a worker before the build',
        'the last round for the approver',
        'temporary file outside the repo',
        'A resumed builder gets the same messages as today',
        '`workers.<name>.model` in the job\'s plan, else the `model:` of its agent file',
        'only when that model is known',
        'set stage `needs-human` with a note that names the worker',
        'Never run the built-in prompt instead',
        '`/factory rework` uses the reviewers of the job\'s plan',
      ])
        expect(workers).toContain(s)
    })

    test(`${dir}: no text says a run has 4 reviewers or that the prompt is not used`, () => {
      const text = flat(skill)
      expect(text).not.toMatch(/\b(all |the )?4 reviewer/i)
      expect(text).not.toContain('is not used: every worker runs its built-in prompt')
      expect(text).not.toContain('four parallel reviews')
      const external = flat(section(skill, '## External agents'))
      expect(external).toContain('every worker whose kind may have a `command`')
      expect(external).toContain('For a worker with a body')
      expect(flat(section(skill, '## Repo settings'))).toContain('`workers.<name>.prompt` is used')
      expect(flat(section(skill, '## Onboard'))).toContain('`## Review: <key>` works the same for a reviewer the repo added')
    })

    test(`${dir}: the steps wait for the reviewers of the job`, () => {
      const steps = flat(section(skill, '## Running a job'))
      expect(steps).toContain('Spawn the reviewers (`REVIEWERS`')
      expect(steps).toContain('the review file of every reviewer exists')
      expect(steps).toContain('Once every review is `PASS`')
      expect(flat(section(skill, '## Test guard'))).toContain('the reviewer files only')
    })

    test(`${dir}: custom-worker.md is there`, () => {
      expect(existsSync(join(root, dir, 'agents', 'custom-worker.md'))).toBe(true)
    })
  }

  test('the OpenCode skill ignores the Claude models for a new worker', () => {
    expect(flat(section(read('../core/opencode/skills/factory/SKILL.md'), '## Workers'))).toContain('Under OpenCode these Claude models stay ignored')
  })
})
