// The checks gate's environment classifier: which infra kind a failed check's exit code and output name, and the
// committed factory.cjs `check-infra` command that the orchestrator calls with that output on stdin.
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { classifyInfra } from '../src/checkgate'

const repo = join(import.meta.dir, '..')
const node = Bun.which('node')!
const SCRIPTS = ['../core/claude/skills/factory/scripts/factory.cjs', '../core/opencode/skills/factory/scripts/factory.cjs']

function cli(script: string, args: string[]) {
  const r = spawnSync(node, [join(repo, script), 'check-infra', ...args], {
    cwd: repo,
    encoding: 'utf8',
    input: '',
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

describe('classifyInfra', () => {
  test('AC-5: missing tool by exit code 127 or its output', () => {
    expect(classifyInfra(127, '')).toBe('missing-tool')
    expect(classifyInfra(127, 'anything at all')).toBe('missing-tool')
    for (const output of [
      'sh: npm: command not found',
      'bash: line 1: make: command not found',
      'executable file not found in $PATH',
      'Error: spawn npm ENOENT',
      'spawn /usr/local/bin/node ENOENT',
    ])
      expect(classifyInfra(1, output)).toBe('missing-tool')
  })

  test('AC-5: disk full from ENOSPC, its message, quota or EDQUOT', () => {
    for (const output of [
      'write ENOSPC: no space left on device, write',
      'No space left on device',
      'cp: error writing: disk quota exceeded',
      'EDQUOT: Disk quota exceeded',
    ])
      expect(classifyInfra(1, output)).toBe('disk-full')
  })

  test('AC-5: network from the listed codes and messages', () => {
    for (const output of [
      'getaddrinfo ENOTFOUND registry.npmjs.org',
      'getaddrinfo EAI_AGAIN registry.npmjs.org',
      'connect ECONNREFUSED 127.0.0.1:5432',
      'read ECONNRESET',
      'request to https://example.com failed, reason: connect ETIMEDOUT',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'network is unreachable',
      'Temporary failure in name resolution',
    ])
      expect(classifyInfra(1, output)).toBe('network')
  })

  test('AC-5: ordinary test failures and passing commands return null', () => {
    for (const output of [
      '',
      'AssertionError: expected 1 to be 2\n  at test/a.test.ts:4:3',
      'Tests: 1 failed, 12 passed, 13 total\nTest Suites: 1 failed',
      'error: expected `;`',
      '42 | expect(value).toBe(2)\n   | nested 2\n',
    ])
      expect(classifyInfra(1, output)).toBeNull()
    expect(classifyInfra(2, 'AssertionError')).toBeNull()
    expect(classifyInfra(1, '')).toBeNull()
    expect(classifyInfra(0, 'ENOSPC command not found ETIMEDOUT')).toBeNull()
  })
})

describe('AC-5: the bundled factory.cjs check-infra command', () => {
  const run = (args: string[], input = '', script = SCRIPTS[0]) => {
    const r = spawnSync(node, [join(repo, script), 'check-infra', ...args], { cwd: repo, encoding: 'utf8', input })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }

  test.each(SCRIPTS)('%s prints one JSON line for each kind and null', script => {
    expect(run(['127'], '', script)).toEqual({ status: 0, stdout: '{"kind":"missing-tool"}\n', stderr: '' })
    expect(run(['1'], 'sh: foo: command not found\n', script)).toEqual({
      status: 0,
      stdout: '{"kind":"missing-tool"}\n',
      stderr: '',
    })
    expect(run(['1'], 'write ENOSPC: no space left on device\n', script)).toEqual({
      status: 0,
      stdout: '{"kind":"disk-full"}\n',
      stderr: '',
    })
    expect(run(['1'], 'Error: connect ECONNREFUSED 127.0.0.1:80\n', script)).toEqual({
      status: 0,
      stdout: '{"kind":"network"}\n',
      stderr: '',
    })
    expect(run(['1'], 'AssertionError: expected 1 to be 2\nTests: 1 failed\n', script)).toEqual({
      status: 0,
      stdout: '{"kind":null}\n',
      stderr: '',
    })
    expect(run(['0'], '', script)).toEqual({ status: 0, stdout: '{"kind":null}\n', stderr: '' })
  })

  test('bad arguments exit 1 with a stderr message and empty stdout', () => {
    for (const args of [[], ['abc'], ['1.5'], ['-1'], ['127', 'extra'], ['127', 'extra', 'more']]) {
      const r = cli(SCRIPTS[0], args)
      expect([args, r.status, r.stdout]).toEqual([args, 1, ''])
      expect(r.stderr).not.toBe('')
    }
  })
})
