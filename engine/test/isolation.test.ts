// Container isolation: the settings, the Docker arguments and the proxy (factory job 041-container-isolation).
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as http from 'node:http'
import * as net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  IMAGE_PROBLEM,
  ISOLATION_PROBLEM,
  PROXY_IMAGE,
  containerFromText,
  hostAllowed,
  isGitName,
  isMountablePath,
  isWorktreeName,
  jobContainerArgs,
  networkArgs,
  proxyContainerArgs,
  proxyDecision,
} from '../src/isolation'
import { parseRepoSettings } from '../src/settings'

const parse = (data: unknown) => parseRepoSettings(JSON.stringify(data))
const example = {
  isolation: 'container',
  container: { image: 'storefront-dev', allow: ['registry.npmjs.org', '*.githubusercontent.com'] },
}

describe('settings', () => {
  test('AC1: the example, no keys, and worktree without container', () => {
    expect(parse(example)).toEqual({ settings: example as never, problems: [] })
    expect(parse({ merge: 'pr' })).toEqual({ settings: { merge: 'pr' }, problems: [] })
    expect(parse({ isolation: 'worktree' })).toEqual({ settings: { isolation: 'worktree' }, problems: [] })
    expect(parse({ isolation: 'container', container: { image: 'a/b:1@sha256' } }).settings.container).toEqual({
      image: 'a/b:1@sha256',
      allow: [],
    })
  })

  test('AC2: a bad isolation or container names the key, never the value', () => {
    for (const isolation of ['SECRET', 'Container', ' container', null, 1, true])
      expect(parse({ isolation })).toEqual({ settings: {}, problems: [ISOLATION_PROBLEM] })
    expect(parse({ isolation: 'container' }).problems).toEqual([
      'container.image is required when isolation is "container"',
    ])
    for (const image of [undefined, '', '-SECRET', 'SECRET image', 'SECRET;x', 'a'.repeat(256), 5]) {
      const r = parse({ isolation: 'container', container: { image } })
      expect(r.problems).toEqual([IMAGE_PROBLEM])
      expect(r.settings.container).toBeUndefined()
    }
    expect(parse({ container: 'SECRET' }).problems).toEqual(['container must be an object with an image'])
    expect(parse({ container: { image: 'a', mounts: 'SECRET' } }).problems).toEqual([
      'container.mounts is not a known key (image, allow)',
    ])
    expect(parse({ container: { image: 'a', allow: 'SECRET' } }).problems).toEqual([
      'container.allow must be an array of host names',
    ])
    const hosts = (n: number) => Array.from({ length: n }, (_, i) => `h${i}.example.com`)
    expect(parse({ container: { image: 'a', allow: hosts(50) } }).problems).toEqual([])
    expect(parse({ container: { image: 'a', allow: hosts(51) } }).problems).toEqual([
      'container.allow has more than 50 entries',
    ])
  })

  test.each([
    'https://example.com',
    'example.com:443',
    'example.com/path',
    '10.0.0.1',
    '127.1',
    '0x7f.0x1',
    '[::1]',
    '::1',
    '*',
    '*.',
    '*.com',
    '*.*.example.com',
    'a.*.example.com',
    'localhost',
    'printer.local',
    'host.docker.internal',
    'metadata.google.INTERNAL',
    'app.localhost',
    'example.com.',
    'exa mple.com',
    '',
    7,
  ])('AC2: the host %p is refused', host => {
    const r = parse({ container: { image: 'a', allow: ['ok.example.com', host] } })
    expect(r.problems).toEqual(['container.allow[1] is not a host name such as registry.npmjs.org or *.example.com'])
    expect(r.settings.container).toBeUndefined()
  })

  test('the script accepts only a valid container setting', () => {
    expect(containerFromText(JSON.stringify(example))).toEqual({ container: example.container })
    const problem = (text: string) => (containerFromText(text) as { problem: string }).problem
    expect(problem('{"isolation": "container", SECRET')).toBe('not valid JSON')
    expect(problem('[]')).toContain('JSON object')
    expect(problem('{}')).toBe('isolation is not "container"')
    expect(problem('{"isolation":"worktree","container":{"image":"a"}}')).toBe('isolation is not "container"')
    expect(problem('{"isolation":"contaner","container":{"image":"a"}}')).toBe(ISOLATION_PROBLEM)
  })
})

test('AC3: the host match is exact or a subdomain, without case', () => {
  const allow = ['*.example.com', 'Registry.npmjs.org']
  for (const h of ['a.example.com', 'a.b.example.com', 'A.EXAMPLE.com', 'registry.NPMJS.org'])
    expect(hostAllowed(h, allow)).toBe(true)
  for (const h of [
    'example.com',
    'badexample.com',
    'example.com.evil.test',
    '.example.com',
    'evil/a.example.com',
    'a.registry.npmjs.org',
    'a.example.com.',
    '',
  ])
    expect(hostAllowed(h, allow)).toBe(false)
})

// The values that follow a repeated flag.
const all = (args: string[], flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []))

test('a .git name is found without case and with the characters HFS+ ignores', () => {
  for (const n of ['.git', '.GIT', '.Git', '.g\u200cit']) expect(isGitName(n)).toBe(true)
  for (const n of ['.gitignore', 'git', '.github', 'x.git']) expect(isGitName(n)).toBe(false)
})

describe('docker arguments', () => {
  const base = {
    name: 'n',
    job: '041-x',
    image: 'img',
    worktree: '/repo/.worktrees/041-x',
    uid: 501,
    gid: 20,
    command: "npm test -- 'a b' $HOME; echo $(id)",
  }

  test('AC4: the job container has the listed flags, two binds and the listed environment', () => {
    process.env.SANDBOX_MARKER = 'marker-secret'
    process.env.HTTP_PROXY_MARKER = 'marker-secret'
    const args = jobContainerArgs(base)
    delete process.env.SANDBOX_MARKER
    delete process.env.HTTP_PROXY_MARKER
    expect(args.slice(0, 3)).toEqual(['run', '--rm', '--init'])
    expect(all(args, '--cap-drop')).toEqual(['ALL'])
    expect(all(args, '--security-opt')).toEqual(['no-new-privileges'])
    expect(all(args, '--pids-limit')).toEqual(['4096'])
    expect(all(args, '--pull')).toEqual(['never'])
    expect(all(args, '--user')).toEqual(['501:20'])
    expect(all(args, '--label')).toEqual(['factory.job=041-x'])
    expect(all(args, '--workdir')).toEqual([base.worktree])
    expect(all(args, '--mount')).toEqual([
      `type=bind,source=${base.worktree},target=${base.worktree}`,
      `type=bind,source=${base.worktree}/.git,target=${base.worktree}/.git,readonly`,
    ])
    expect(args.slice(args.indexOf('--entrypoint'))).toEqual(['--entrypoint', 'sh', 'img', '-c', base.command])
    const names = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'FTP_PROXY', 'NO_PROXY']
    expect(all(args, '--env').sort()).toEqual(
      ['HOME=/tmp', ...names.map(n => `${n}=`), ...names.map(n => `${n.toLowerCase()}=`)].sort(),
    )
    for (const flag of ['-v', '--volume', '-e', '--env-file', '-t', '-i', '--privileged']) expect(args).not.toContain(flag)
    const text = args.join('\n')
    expect(text).not.toContain('marker-secret')
    expect(text).not.toContain('docker.sock')
    expect(text).not.toContain(`source=${process.env.HOME},`)
  })

  test('AC5: an empty allow has no network', () => {
    const args = jobContainerArgs(base)
    expect(all(args, '--network')).toEqual(['none'])
    expect(args).not.toContain('--dns')
  })

  test('AC5: with a proxy the job is only on the internal network', () => {
    const args = jobContainerArgs({ ...base, network: { name: 'net1', proxy: 'proxy1' } })
    expect(all(args, '--network')).toEqual(['net1'])
    expect(all(args, '--dns')).toEqual(['127.0.0.1'])
    const env = all(args, '--env')
    for (const n of ['HTTP_PROXY', 'https_proxy', 'ALL_PROXY']) expect(env).toContain(`${n}=http://proxy1:3128`)
    expect(env).toContain('FTP_PROXY=')
    expect(networkArgs('net1', '041-x')).toContain('--internal')
    expect(all(networkArgs('net1', '041-x'), '--label')).toEqual(['factory.job=041-x'])

    const proxy = proxyContainerArgs({
      ...{ name: 'proxy1', job: '041-x', script: '/skill/sandbox.cjs', uid: 0, gid: 0 },
      allow: ['a.example.com', '*.b.com'],
    })
    expect(proxy.slice(-5)).toEqual([PROXY_IMAGE, '/sandbox.cjs', 'proxy', 'a.example.com', '*.b.com'])
    expect(all(proxy, '--mount')).toEqual(['type=bind,source=/skill/sandbox.cjs,target=/sandbox.cjs,readonly'])
    expect(all(proxy, '--user')).toEqual(['1000:1000'])
    expect(all(proxy, '--cap-drop')).toEqual(['ALL'])
    expect(proxy).toContain('--read-only')
    expect(all(proxy, '--env')).toContain('HTTP_PROXY=')
    expect(PROXY_IMAGE).toMatch(/^node:22-alpine@sha256:[0-9a-f]{64}$/)
  })

  test('a path that could add a mount option is refused', () => {
    expect(isMountablePath('/a b/c')).toBe(true)
    for (const p of ['/a,readonly', '/a"b', 'rel', '/a\nb']) expect(isMountablePath(p)).toBe(false)
  })

  test('AC-9: a worktree name is a safe direct child of the worktrees folder', () => {
    for (const name of ['007-demo-base', '001-checks-gate-base-infra-base', 'base', 'a.b-c_d'])
      expect(isWorktreeName(name)).toBe(true)
    for (const name of [
      '',
      '.',
      '..',
      '../x',
      'a/b',
      'a\\b',
      'a..b',
      '..base',
      'base..',
      '/abs',
      'a\u0000b',
      'a\nb',
      'x'.repeat(201),
    ])
      expect(isWorktreeName(name)).toBe(false)
  })

  test('AC-9: a base worktree keeps the job label and name while mounting the base folder', () => {
    const args = jobContainerArgs({
      name: 'n',
      job: '007-demo',
      image: 'img',
      worktree: '/repo/.worktrees/007-demo-base',
      uid: 501,
      gid: 20,
      command: 'true',
    })
    expect(all(args, '--label')).toEqual(['factory.job=007-demo'])
    expect(all(args, '--workdir')).toEqual(['/repo/.worktrees/007-demo-base'])
    expect(all(args, '--mount')).toEqual([
      'type=bind,source=/repo/.worktrees/007-demo-base,target=/repo/.worktrees/007-demo-base',
      'type=bind,source=/repo/.worktrees/007-demo-base/.git,target=/repo/.worktrees/007-demo-base/.git,readonly',
    ])
  })
})

describe('AC9: the proxy', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sandbox-proxy-'))
  const servers: net.Server[] = []
  let child: ChildProcess
  let output = ''
  let port = 0

  const listen = async (server: net.Server) => {
    servers.push(server)
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    return (server.address() as net.AddressInfo).port
  }

  beforeAll(async () => {
    const echo = await listen(net.createServer(s => s.pipe(s)))
    const web = await listen(
      http.createServer((req, res) => {
        let body = ''
        req.on('data', d => (body += d))
        req.on('end', () => res.writeHead(201).end(`${req.method} ${req.url} ${req.headers.host} ${body}`))
      }),
    )
    const built = await Bun.build({
      entrypoints: [join(import.meta.dir, 'fixtures', 'sandbox-proxy-server.ts')],
      target: 'node',
    })
    const script = join(dir, 'proxy.mjs')
    writeFileSync(script, await built.outputs[0].text())
    child = spawn(Bun.which('node')!, [script, String(echo), String(web)], { stdio: ['ignore', 'pipe', 'inherit'] })
    child.stdout!.on('data', d => (output += d))
    while (!output.includes('\n')) await Bun.sleep(10)
    port = Number(/^port (\d+)/.exec(output)![1])
  })
  afterAll(() => {
    child.kill()
    servers.forEach(s => s.close())
    rmSync(dir, { recursive: true, force: true })
  })
  beforeEach(() => {
    output = ''
  })

  const lines = async (count: number) => {
    while (output.split('\n').length <= count) await Bun.sleep(5)
    return output.trim().split('\n')
  }

  // Raw text in, raw text out: what a hostile client would send.
  const send = (request: string, until: (text: string) => boolean, then?: string) =>
    new Promise<string>((done, fail) => {
      let text = ''
      const s = net.connect({ host: '127.0.0.1', port }, () => s.write(request))
      s.on('data', d => {
        text += d
        if (then && text.includes('\r\n\r\n')) {
          s.write(then)
          then = undefined
        }
        if (until(text)) {
          s.destroy()
          done(text)
        }
      })
      s.on('end', () => done(text))
      s.on('error', fail)
    })

  test('tunnels an allowed CONNECT and forwards an allowed plain request', async () => {
    const tunnel = await send(
      'CONNECT OK.example.com:443 HTTP/1.1\r\nHost: evil.test\r\n\r\n',
      t => t.includes('ping'),
      'ping',
    )
    expect(tunnel).toStartWith('HTTP/1.1 200')
    const plain = await send(
      'POST http://ok.example.com/a?b=1 HTTP/1.1\r\nHost: evil.test\r\nContent-Length: 2\r\n\r\nhi',
      t => t.includes('example.com hi'),
    )
    expect(plain).toStartWith('HTTP/1.1 201')
    // The Host header is rebuilt from the target, so an allowed server is not asked for another site.
    expect(plain).toContain('POST /a?b=1 ok.example.com hi')
    expect(await lines(2)).toEqual(['connect ok.example.com:443', 'connect ok.example.com:80'])
  })

  test.each([
    ['another host', 'CONNECT evil.test:443', 'evil.test:443'],
    ['another port', 'CONNECT ok.example.com:22', 'ok.example.com:22'],
    ['an IP address', 'CONNECT 10.0.0.1:443', '10.0.0.1:443'],
    ['an IPv6 address', 'CONNECT [::1]:443', '[::1]:443'],
    ['a plain request to another host', 'GET http://evil.test/', 'evil.test'],
    ['a plain request to another port', 'GET http://ok.example.com:8080/', 'ok.example.com:8080'],
    ['user info before the host', 'GET http://ok.example.com@evil.test/', 'evil.test'],
    ['https without a tunnel', 'GET https://ok.example.com/', 'ok.example.com'],
    ['a relative target', 'GET /', 'unknown target'],
  ])('answers 403 to %s, whatever the Host header says', async (_, line, named) => {
    const answer = await send(`${line} HTTP/1.1\r\nHost: ok.example.com\r\n\r\n`, t => t.includes('blocked'))
    expect(answer).toStartWith('HTTP/1.1 403')
    // The one line is the refusal: there was no connection.
    const log = await lines(1)
    expect(log).toHaveLength(1)
    expect(log[0]).toStartWith(`blocked ${named} (`)
  })

  test('a refused target is cut down to safe characters', () => {
    const d = proxyDecision('CONNECT', 'a\u001b[31m<b>:443', [])
    expect(d).toMatchObject({ ok: false, target: 'a[31mb:443' })
  })
})
