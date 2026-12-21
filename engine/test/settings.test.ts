import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  MODEL_ALIASES,
  ROLES,
  agentFileModel,
  approveText,
  explicitValue,
  isValidModel,
  parseRepoSettings,
  resolveRoleModels,
  resolveSettings,
  runEnv,
  tabRunEnv,
  writeModels,
} from '../src/settings'

describe('settings', () => {
  test('AC1: settings.ts does not import vscode', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'src', 'settings.ts'), 'utf8')
    expect(src).not.toMatch(/from ['"]vscode['"]/)
  })

  test('029 AC2: repo harness, its problem, and precedence', () => {
    expect(parseRepoSettings('{"harness":"opencode"}')).toEqual({
      settings: { harness: 'opencode' },
      problems: [],
    })
    expect(parseRepoSettings('{"harness":"codex","baseBranch":"dev"}')).toEqual({
      settings: { baseBranch: 'dev' },
      problems: ['harness must be "claude" or "opencode"'],
    })
    expect(resolveSettings({ harness: 'opencode' }, {}).harness).toBe('opencode')
    expect(resolveSettings({ harness: 'opencode' }, { harness: 'claude' }).harness).toBe('claude')
    expect(resolveSettings({}, {}).harness).toBe('claude')
  })

  test('AC2: parses the full example with no problems', () => {
    const text = JSON.stringify({
      baseBranch: 'main',
      preview: { command: 'bun run start', setup: 'bun install', port: 3100, path: '/' },
    })
    expect(parseRepoSettings(text)).toEqual({
      settings: {
        baseBranch: 'main',
        preview: { command: 'bun run start', setup: 'bun install', port: 3100, path: '/' },
      },
      problems: [],
    })
  })

  test('AC2: trims string values, setup included', () => {
    const r = parseRepoSettings('{"baseBranch":" dev ","preview":{"setup":"  a  ","command":" b ","path":" /x "}}')
    expect(r.settings).toEqual({ baseBranch: 'dev', preview: { setup: 'a', command: 'b', path: '/x' } })
  })

  test('AC3: invalid JSON, [] and "x" give empty settings and one problem', () => {
    for (const text of ['{not json', '[]', '"x"', 'null', '']) {
      const r = parseRepoSettings(text)
      expect(r.settings).toEqual({})
      expect(r.problems).toHaveLength(1)
    }
  })

  test('AC4: bad fields are skipped with one problem each, good ones kept', () => {
    const r = parseRepoSettings('{"baseBranch":"dev","preview":{"port":"3000","command":"  ","setup":5,"path":"/x"}}')
    expect(r.settings).toEqual({ baseBranch: 'dev', preview: { path: '/x' } })
    expect(r.problems).toHaveLength(3)
    for (const field of ['preview.port', 'preview.command', 'preview.setup']) {
      expect(r.problems.some(p => p.startsWith(field + ' '))).toBe(true)
    }
  })

  test('AC4: port range and integer checks', () => {
    for (const port of [0, 70000, 3.5, -1]) {
      const r = parseRepoSettings(JSON.stringify({ preview: { port } }))
      expect(r.settings).toEqual({})
      expect(r.problems).toEqual(['preview.port must be an integer from 1 to 65535'])
    }
    for (const port of [1, 65535]) {
      expect(parseRepoSettings(JSON.stringify({ preview: { port } }))).toEqual({
        settings: { preview: { port } },
        problems: [],
      })
    }
  })

  test('AC4: preview that is not an object, empty baseBranch, unknown keys', () => {
    const r = parseRepoSettings('{"preview":"x"}')
    expect(r.settings).toEqual({})
    expect(r.problems).toHaveLength(1)
    expect(r.problems[0]).toStartWith('preview ')
    expect(parseRepoSettings('{"preview":[]}').problems).toEqual(['preview must be an object'])
    expect(parseRepoSettings('{"baseBranch":""}').problems).toEqual(['baseBranch must be a non-empty string'])
    expect(parseRepoSettings('{"foo":1,"preview":{"bar":2}}')).toEqual({ settings: {}, problems: [] })
  })

  test('AC5: explicitValue follows VSCode precedence and counts a set default', () => {
    expect(explicitValue(undefined)).toBeUndefined()
    expect(explicitValue({})).toBeUndefined()
    expect(explicitValue({ globalValue: 1 })).toBe(1)
    expect(explicitValue({ globalValue: 1, workspaceValue: 2 })).toBe(2)
    expect(explicitValue({ globalValue: 1, workspaceValue: 2, workspaceFolderValue: 3 })).toBe(3)
    expect(explicitValue({ workspaceValue: 3100 })).toBe(3100)
    expect(explicitValue({ workspaceValue: '' })).toBe('')
  })

  test('AC6: resolveSettings precedence: user, then repo, then default', () => {
    expect(resolveSettings({}, {})).toEqual(DEFAULT_SETTINGS)
    const r = resolveSettings({ preview: { port: 4000, setup: 'a' } }, { preview: { port: 5000 } })
    expect(r).toEqual({
      harness: DEFAULT_SETTINGS.harness,
      baseBranch: DEFAULT_SETTINGS.baseBranch,
      merge: DEFAULT_SETTINGS.merge,
      preview: {
        port: 5000,
        setup: 'a',
        command: DEFAULT_SETTINGS.preview.command,
        path: DEFAULT_SETTINGS.preview.path,
      },
      maxParallel: DEFAULT_SETTINGS.maxParallel,
      backgroundWaitMin: DEFAULT_SETTINGS.backgroundWaitMin,
    })
    expect(resolveSettings({ preview: { setup: 'a' } }, { preview: { setup: '' } }).preview.setup).toBe('')
    expect(resolveSettings({ baseBranch: 'dev' }, {}).baseBranch).toBe('dev')
    expect(resolveSettings({ baseBranch: 'dev' }, { baseBranch: 'trunk' }).baseBranch).toBe('trunk')
  })

  test('AC6: resolveSettings does not mutate DEFAULT_SETTINGS', () => {
    const r = resolveSettings({}, { preview: { port: 1 } })
    r.preview.command = 'changed'
    expect(DEFAULT_SETTINGS.preview.port).toBe(3100)
    expect(DEFAULT_SETTINGS.preview.command).toBe('bun run start')
  })
})

describe('role models (017)', () => {
  test('AC1: ROLES and MODEL_ALIASES', () => {
    expect([...ROLES]).toEqual([
      'planner',
      'triager',
      'spec-writer',
      'builder',
      'estimator',
      'security-reviewer',
      'ux-reviewer',
      'ui-reviewer',
      'code-reviewer',
      'verifier',
      'approver',
      'retro',
      'scorer',
    ])
    expect([...MODEL_ALIASES]).toEqual(['opus', 'sonnet', 'haiku', 'fable'])
    const src = readFileSync(join(import.meta.dir, '..', 'src', 'settings.ts'), 'utf8')
    expect(src).not.toMatch(/from ['"]vscode['"]/)
  })

  test('AC2: isValidModel', () => {
    for (const v of ['opus', 'sonnet', 'haiku', 'fable', ' sonnet ', 'claude-opus-4-5-20251101'])
      expect(isValidModel(v)).toBe(true)
    for (const v of ['', 'gpt-4', 'Opus 4', 'claude-', 'claude-' + 'a'.repeat(94), 42, null, 'claude-opus 4']) {
      expect(isValidModel(v)).toBe(false)
    }
    expect(('claude-' + 'a'.repeat(94)).length).toBe(101)
    expect(isValidModel('claude-' + 'a'.repeat(93))).toBe(true)
  })

  test('AC3: parses valid models next to baseBranch and preview', () => {
    const r = parseRepoSettings('{"models":{"builder":"sonnet","approver":"claude-opus-4-5"}}')
    expect(r.problems).toEqual([])
    expect(r.settings.models).toEqual({ builder: 'sonnet', approver: 'claude-opus-4-5' })
    const all = parseRepoSettings('{"baseBranch":"dev","preview":{"port":4000},"models":{"builder":" haiku "}}')
    expect(all.problems).toEqual([])
    expect(all.settings).toEqual({ baseBranch: 'dev', preview: { port: 4000 }, models: { builder: 'haiku' } })
  })

  test('AC4: bad models entries become problems', () => {
    const unknown = parseRepoSettings('{"models":{"reviewer":"opus"}}')
    expect(unknown.problems.length).toBe(1)
    expect(unknown.problems[0]).toContain('models.reviewer is not a factory role')
    expect(unknown.problems[0]).toContain(ROLES.join(', '))
    expect(unknown.settings.models).toBeUndefined()
    // The value of an unknown key is never echoed.
    expect(parseRepoSettings('{"models":{"x":"secret-value"}}').problems[0]).not.toContain('secret-value')

    expect(parseRepoSettings('{"models":{"builder":"gpt"}}').problems).toEqual([
      'models.builder must be opus, sonnet, haiku, fable or a full model id such as claude-…',
    ])
    expect(parseRepoSettings('{"models":[]}').problems).toEqual(['models must be an object'])

    const mixed = parseRepoSettings(
      '{"models":{"builder":"opus","reviewer":"opus","approver":"gpt","estimator":"haiku"}}',
    )
    expect(mixed.settings.models).toEqual({ builder: 'opus', estimator: 'haiku' })
    expect(mixed.problems.length).toBe(2)
  })

  test('AC5: agentFileModel reads the real agent files', () => {
    const expected: Record<string, string> = {
      planner: 'opus',
      triager: 'haiku',
      'spec-writer': 'opus',
      builder: 'opus',
      estimator: 'haiku',
      'security-reviewer': 'opus',
      'ux-reviewer': 'sonnet',
      'ui-reviewer': 'sonnet',
      'code-reviewer': 'sonnet',
      verifier: 'sonnet',
      approver: 'opus',
      retro: 'haiku',
      scorer: 'haiku',
    }
    for (const role of ROLES) {
      const text = readFileSync(join(import.meta.dir, '..', '../core/claude', 'agents', `${role}.md`), 'utf8')
      expect(agentFileModel(text)).toBe(expected[role])
    }
  })

  test('AC5: agentFileModel edge cases', () => {
    expect(agentFileModel('---\nname: x\nmodel: "sonnet"\n---\nbody')).toBe('sonnet')
    expect(agentFileModel("---\nmodel: 'haiku'\n---\n")).toBe('haiku')
    expect(agentFileModel('# no frontmatter\nmodel: opus\n')).toBeUndefined()
    expect(agentFileModel('---\nname: x\n---\nbody')).toBeUndefined()
    expect(agentFileModel('---\nname: x\n---\nmodel: opus\n')).toBeUndefined()
    expect(agentFileModel(undefined)).toBeUndefined()
  })

  test('AC6: resolveRoleModels', () => {
    const r = resolveRoleModels({ builder: 'sonnet' }, { builder: 'opus', approver: 'opus' })
    expect(r.map(e => e.role)).toEqual([...ROLES])
    expect(r.find(e => e.role === 'builder')).toEqual({
      role: 'builder',
      model: 'sonnet',
      source: 'repo',
      agentModel: 'opus',
    })
    expect(r.find(e => e.role === 'approver')).toEqual({
      role: 'approver',
      model: 'opus',
      source: 'agent',
      agentModel: 'opus',
    })
    expect(r.find(e => e.role === 'estimator')).toEqual({ role: 'estimator', model: 'inherit', source: 'none' })
    expect(resolveRoleModels(undefined, {}).every(e => e.source === 'none')).toBe(true)
  })

  test('AC7: writeModels keeps every other field and its order', () => {
    const input = { preview: { command: 'x', port: 3100 }, baseBranch: 'dev', extra: [1] }
    const r = writeModels(JSON.stringify(input), { builder: 'sonnet' })
    if (!('text' in r)) throw new Error(r.error)
    const out = JSON.parse(r.text)
    expect(Object.keys(out)).toEqual(['preview', 'baseBranch', 'extra', 'models'])
    expect(out.preview).toEqual(input.preview)
    expect(out.baseBranch).toBe('dev')
    expect(out.extra).toEqual([1])
    expect(out.models).toEqual({ builder: 'sonnet' })
    expect(r.text.endsWith('\n')).toBe(true)
  })

  test('AC7: writeModels removes, keeps unknown keys, and starts from nothing', () => {
    const empty = writeModels('{"baseBranch":"dev","models":{"builder":"opus"}}', {})
    expect('text' in empty && JSON.parse(empty.text)).toEqual({ baseBranch: 'dev' })
    const unknown = writeModels('{"models":{"reviewer":"opus","builder":"opus"}}', { approver: 'haiku' })
    expect('text' in unknown && JSON.parse(unknown.text)).toEqual({ models: { reviewer: 'opus', approver: 'haiku' } })
    const fresh = writeModels(undefined, { builder: ' sonnet ' })
    expect('text' in fresh && fresh.text).toBe('{\n  "models": {\n    "builder": "sonnet"\n  }\n}\n')
  })

  test('AC7: writeModels refuses bad input', () => {
    expect('error' in writeModels('{not json', { builder: 'opus' })).toBe(true)
    expect('error' in writeModels('[]', { builder: 'opus' })).toBe(true)
    expect('error' in writeModels('{}', { builder: 'gpt' })).toBe(true)
  })
})

describe('merge mode (018)', () => {
  const PROBLEM = 'merge must be "local" or "pr"'

  test('AC2: merge parses local and pr (trimmed) with no problems', () => {
    expect(parseRepoSettings('{"merge":"pr"}')).toEqual({ settings: { merge: 'pr' }, problems: [] })
    expect(parseRepoSettings('{"merge":" local "}')).toEqual({ settings: { merge: 'local' }, problems: [] })
  })

  test('AC2: a bad merge value is skipped with one problem, and the other fields still parse', () => {
    for (const bad of ['PR', 'remote', 1, null, {}]) {
      const r = parseRepoSettings(JSON.stringify({ merge: bad, baseBranch: 'develop', preview: { port: 4000 } }))
      expect(r.settings.merge).toBeUndefined()
      expect(r.problems).toEqual([PROBLEM])
      expect(r.settings.baseBranch).toBe('develop')
      expect(r.settings.preview).toEqual({ port: 4000 })
    }
  })

  test('AC3: resolveSettings precedence for merge', () => {
    expect(resolveSettings({ merge: 'local' }, { merge: 'pr' }).merge).toBe('pr')
    expect(resolveSettings({ merge: 'pr' }, {}).merge).toBe('pr')
    expect(resolveSettings({ merge: 'pr' }, { merge: undefined }).merge).toBe('pr')
    expect(resolveSettings({}, {}).merge).toBe('local')
  })

  test('AC4: runEnv passes the merge mode and a safe base branch only', () => {
    expect(runEnv({ ...DEFAULT_SETTINGS, merge: 'pr', baseBranch: 'develop' })).toEqual({
      FACTORY_MERGE: 'pr',
      FACTORY_BASE_BRANCH: 'develop',
    })
    expect(runEnv(DEFAULT_SETTINGS)).toEqual({ FACTORY_MERGE: 'local', FACTORY_BASE_BRANCH: 'main' })
    expect(runEnv({ ...DEFAULT_SETTINGS, baseBranch: 'release/1.2_x' }).FACTORY_BASE_BRANCH).toBe('release/1.2_x')
    for (const bad of ['-x', 'main; rm -rf /', 'a b', '$(id)', '']) {
      const env = runEnv({ ...DEFAULT_SETTINGS, baseBranch: bad })
      expect(env.FACTORY_MERGE).toBe('local')
      expect('FACTORY_BASE_BRANCH' in env).toBe(false)
    }
  })

  test('035 AC6: tabRunEnv adds the started-by marker, and runEnv has none', () => {
    const extra = { FACTORY_MERGE: 'pr' }
    expect(tabRunEnv(extra)).toEqual({ FACTORY_MERGE: 'pr', FACTORY_STARTED_BY: 'tab' })
    expect(extra).toEqual({ FACTORY_MERGE: 'pr' })
    expect(tabRunEnv()).toEqual({ FACTORY_STARTED_BY: 'tab' })
    expect('FACTORY_STARTED_BY' in runEnv(DEFAULT_SETTINGS)).toBe(false)
  })

  test('AC5: approveText per mode', () => {
    expect(approveText('local')).toEqual({ button: 'Approve and merge', verb: 'Merges', toast: 'Merged' })
    expect(approveText('pr')).toEqual({
      button: 'Approve and open PR',
      verb: 'Opens a pull request for',
      toast: 'Opening PR for',
    })
  })
})

describe('maxParallel (023)', () => {
  const PROBLEM = 'maxParallel must be an integer from 1 to 4'

  test('AC1: parseRepoSettings accepts an integer from 1 to 4', () => {
    expect(parseRepoSettings('{"maxParallel":3}')).toEqual({ settings: { maxParallel: 3 }, problems: [] })
    for (const n of [1, 4]) expect(parseRepoSettings(JSON.stringify({ maxParallel: n })).settings.maxParallel).toBe(n)
  })

  test('AC1: 0, 5, 2.5, "2" and null are skipped with one problem', () => {
    for (const v of ['0', '5', '2.5', '"2"', 'null']) {
      const r = parseRepoSettings(`{"maxParallel":${v}}`)
      expect(r.settings.maxParallel).toBeUndefined()
      expect(r.problems).toEqual([PROBLEM])
    }
  })

  test('AC1: resolveSettings: user, then repo, then the default 1', () => {
    expect(DEFAULT_SETTINGS.maxParallel).toBe(1)
    expect(resolveSettings({}, {}).maxParallel).toBe(1)
    expect(resolveSettings({ maxParallel: 2 }, {}).maxParallel).toBe(2)
    expect(resolveSettings({ maxParallel: 2 }, { maxParallel: 4 }).maxParallel).toBe(4)
  })
})

describe('backgroundWaitMin (044 AC13)', () => {
  const PROBLEM = 'backgroundWaitMin must be a non-negative integer'

  test('accepts integers >= 0 including 0 and rejects negative, fractional, string, null and non-integers', () => {
    expect(parseRepoSettings('{"backgroundWaitMin":0}')).toEqual({ settings: { backgroundWaitMin: 0 }, problems: [] })
    expect(parseRepoSettings('{"backgroundWaitMin":45}')).toEqual({ settings: { backgroundWaitMin: 45 }, problems: [] })
    expect(parseRepoSettings('{"backgroundWaitMin":1440}').settings.backgroundWaitMin).toBe(1440)
    for (const bad of ['-1', '1.5', '"5"', 'null', 'true', '[]', '{}']) {
      const r = parseRepoSettings(`{"backgroundWaitMin":${bad}}`)
      expect(r.settings.backgroundWaitMin).toBeUndefined()
      expect(r.problems).toEqual([PROBLEM])
    }
    const both = parseRepoSettings('{"backgroundWaitMin":-1,"maxParallel":2}')
    expect(both.settings).toEqual({ maxParallel: 2 })
    expect(both.problems).toEqual([PROBLEM])
  })

  test('resolveSettings precedence: VSCode over repo over default', () => {
    expect(resolveSettings({}, {}).backgroundWaitMin).toBe(120)
    expect(resolveSettings({ backgroundWaitMin: 30 }, {}).backgroundWaitMin).toBe(30)
    expect(resolveSettings({ backgroundWaitMin: 30 }, { backgroundWaitMin: 0 }).backgroundWaitMin).toBe(0)
    expect(resolveSettings({ backgroundWaitMin: 0 }, {}).backgroundWaitMin).toBe(0)
  })
})

describe('budget (027 AC6)', () => {
  const JOB = 'budget.perJobUsd must be a positive number'
  const DAY = 'budget.perDayUsd must be a positive number'

  test('accepts one or both positive numbers', () => {
    expect(parseRepoSettings('{"budget":{"perJobUsd":5,"perDayUsd":20.5}}')).toEqual({
      settings: { budget: { perJobUsd: 5, perDayUsd: 20.5 } },
      problems: [],
    })
    expect(parseRepoSettings('{"budget":{"perDayUsd":0.01}}').settings.budget).toEqual({ perDayUsd: 0.01 })
    expect(parseRepoSettings('{"budget":{"perJobUsd":3}}').settings.budget).toEqual({ perJobUsd: 3 })
  })

  test('reports a non-object budget', () => {
    for (const v of ['5', '"x"', '[]', 'null']) {
      const r = parseRepoSettings(`{"budget":${v}}`)
      expect(r.settings.budget).toBeUndefined()
      expect(r.problems).toEqual(['budget must be an object'])
    }
  })

  test('skips a zero, negative or string value with its problem and keeps the valid half', () => {
    expect(parseRepoSettings('{"budget":{"perJobUsd":0,"perDayUsd":10}}')).toEqual({
      settings: { budget: { perDayUsd: 10 } },
      problems: [JOB],
    })
    expect(parseRepoSettings('{"budget":{"perJobUsd":4,"perDayUsd":-1}}')).toEqual({
      settings: { budget: { perJobUsd: 4 } },
      problems: [DAY],
    })
    expect(parseRepoSettings('{"budget":{"perJobUsd":"5","perDayUsd":"10"}}')).toEqual({
      settings: {},
      problems: [JOB, DAY],
    })
  })
})

describe('050: approvers and notify settings', () => {
  test('approvers trims, strips one @, and deduplicates case-insensitively keeping the first spelling', () => {
    expect(parseRepoSettings('{"approvers":[" Alice ","@bob","alice","@Alice"]}')).toEqual({
      settings: { approvers: ['Alice', 'bob'] },
      problems: [],
    })
    expect(parseRepoSettings('{"approvers":["@@bob"]}').problems).toEqual(['approvers[0] is not a GitHub login'])
  })

  test('a bad approver names its index and never echoes the value', () => {
    const r = parseRepoSettings('{"approvers":["alice","secret value","bad_login",7]}')
    expect(r.settings.approvers).toEqual(['alice'])
    expect(r.problems).toEqual([
      'approvers[1] is not a GitHub login',
      'approvers[2] is not a GitHub login',
      'approvers[3] is not a GitHub login',
    ])
    for (const problem of r.problems) expect(problem).not.toContain('secret value')
  })

  test('non-array approvers gives one problem, an empty list leaves the key unset', () => {
    for (const bad of ['"alice"', '5', 'null', '{}']) {
      const r = parseRepoSettings(`{"approvers":${bad}}`)
      expect(r.settings.approvers).toBeUndefined()
      expect(r.problems).toEqual(['approvers must be an array of GitHub logins'])
    }
    expect(parseRepoSettings('{"approvers":[]}')).toEqual({ settings: {}, problems: [] })
  })

  test('notify accepts an object with a valid environment variable name and ignores unknown keys', () => {
    expect(parseRepoSettings('{"notify":{"slackWebhookEnv":"FACTORY_SLACK_WEBHOOK","extra":1}}')).toEqual({
      settings: { notify: { slackWebhookEnv: 'FACTORY_SLACK_WEBHOOK' } },
      problems: [],
    })
    expect(parseRepoSettings('{"notify":{"slackWebhookEnv":"_HOOK_2"}}').settings.notify).toEqual({
      slackWebhookEnv: '_HOOK_2',
    })
  })

  test('bad notify gives its documented problem without echoing the value', () => {
    for (const bad of ['"secret"', '5', '[]', 'null']) {
      const r = parseRepoSettings(`{"notify":${bad}}`)
      expect(r.settings.notify).toBeUndefined()
      expect(r.problems).toEqual(['notify must be an object'])
    }
    for (const value of ['{}', '{"slackWebhookEnv":"9BAD"}', '{"slackWebhookEnv":"secret-value"}', '{"slackWebhookEnv":5}']) {
      const r = parseRepoSettings(`{"notify":${value}}`)
      expect(r.settings.notify).toBeUndefined()
      expect(r.problems).toEqual(['notify.slackWebhookEnv must be an environment variable name'])
      for (const p of r.problems) expect(p).not.toContain('secret-value')
    }
  })
})

describe('053: verifier models and agents settings', () => {
  test('models.verifier and agents.verifier are accepted; bad values name the role key', () => {
    const ok = parseRepoSettings('{"models":{"verifier":"sonnet"},"agents":{"verifier":{"command":"codex {promptFile}","timeoutMin":10}}}')
    expect(ok.problems).toEqual([])
    expect(ok.settings.models?.verifier).toBe('sonnet')
    expect(ok.settings.agents?.verifier).toEqual({ command: 'codex {promptFile}', timeoutMin: 10 })
    expect(parseRepoSettings('{"models":{"verifier":"nope"}}').problems).toEqual([
      'models.verifier must be opus, sonnet, haiku, fable or a full model id such as claude-…',
    ])
    expect(parseRepoSettings('{"agents":{"verifier":{"command":"codex {job}"}}}').problems).toEqual([
      'agents.verifier.command may only use the {promptFile} placeholder',
    ])
  })
})


describe('060: retro models and agents settings', () => {
  test('models.retro and agents.retro are accepted; bad values name the role key', () => {
    const ok = parseRepoSettings('{"models":{"retro":"haiku"},"agents":{"retro":{"command":"codex {promptFile}","timeoutMin":10}}}')
    expect(ok.problems).toEqual([])
    expect(ok.settings.models?.retro).toBe('haiku')
    expect(ok.settings.agents?.retro).toEqual({ command: 'codex {promptFile}', timeoutMin: 10 })
    expect(parseRepoSettings('{"models":{"retro":"nope"}}').problems).toEqual([
      'models.retro must be opus, sonnet, haiku, fable or a full model id such as claude-…',
    ])
    expect(parseRepoSettings('{"agents":{"retro":{"command":"codex {job}"}}}').problems).toEqual([
      'agents.retro.command may only use the {promptFile} placeholder',
    ])
  })
})


describe('061: scorer models and agents settings', () => {
  test('models.scorer and agents.scorer are accepted; bad values name the role key', () => {
    const ok = parseRepoSettings('{"models":{"scorer":"haiku"},"agents":{"scorer":{"command":"codex {promptFile}","timeoutMin":10}}}')
    expect(ok.problems).toEqual([])
    expect(ok.settings.models?.scorer).toBe('haiku')
    expect(ok.settings.agents?.scorer).toEqual({ command: 'codex {promptFile}', timeoutMin: 10 })
    expect(parseRepoSettings('{"models":{"scorer":"nope"}}').problems).toEqual([
      'models.scorer must be opus, sonnet, haiku, fable or a full model id such as claude-…',
    ])
    expect(parseRepoSettings('{"agents":{"scorer":{"command":"codex {job}"}}}').problems).toEqual([
      'agents.scorer.command may only use the {promptFile} placeholder',
    ])
  })
})
