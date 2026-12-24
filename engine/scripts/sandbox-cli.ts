// The script behind `## Container isolation` in the /factory skill. `npm run build` bundles it to
// skills/factory/scripts/sandbox.cjs, which needs only Node 18 and Docker. Its pure parts are in src/isolation.ts.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import * as net from 'node:net'
import { join, resolve } from 'node:path'
import { formatProblem, hasFactoryFile, loadFactory } from '../src/factoryfile'
import { absPath } from '../src/layout'
import { layoutAt } from '../src/layoutfile'
import {
  JOB_LABEL,
  PROXY_IMAGE,
  PROXY_PORT,
  containerFromText,
  isAllowEntry,
  isGitName,
  isJobId,
  isWorktreeName,
  isMountablePath,
  jobContainerArgs,
  networkArgs,
  proxyContainerArgs,
  type ContainerSettings,
} from '../src/isolation'
import { createProxy } from './sandbox-proxy'

// Docker's own "the container could not run" code, so every failure that is not the command's looks the same.
const FAILED = 125
const LISTENING = 'proxy listening'
const PROXY_START_MS = 20_000

class Failure extends Error {}

interface Result {
  code: number | null
  out: string
  missing: boolean
}

// One Docker call with its output captured. Never a shell: the arguments hold paths and the job's command.
function docker(args: string[], timeoutMs?: number): Promise<Result> {
  return new Promise(done => {
    let out = ''
    let missing = false
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => child.kill('SIGKILL'), timeoutMs)
    child.stdout.on('data', d => (out += d))
    child.stderr.on('data', d => (out += d))
    child.on('error', () => (missing = true))
    child.on('close', code => {
      clearTimeout(timer)
      done({ code, out, missing })
    })
  })
}

async function step(what: string, args: string[]): Promise<void> {
  const r = await docker(args)
  if (r.code !== 0) throw new Failure(`${what}: ${lastLine(r.out) || 'docker failed'}`)
}

const lastLine = (text: string) => text.trim().split('\n').pop()?.trim() ?? ''

async function checkDocker(): Promise<void> {
  const r = await docker(['version', '--format', '{{.Server.Version}}'], 20_000)
  if (r.missing)
    throw new Failure(
      'Docker not found on PATH. Install Docker (https://docs.docker.com/get-docker/) and start it',
    )
  if (r.code !== 0) throw new Failure('Docker is not running. Start Docker')
}

// From the repo settings file in use. With a factory.yaml, settings.json is never read, whatever is wrong.
function containerOf(root: string): ContainerSettings {
  const layout = layoutAt(root, process.env)
  if (layout.problems.length > 0) throw new Failure(layout.problems[0])
  const paths = layout.paths
  if (hasFactoryFile(root, paths)) {
    const { factory, problems } = loadFactory(root, paths)
    if (!factory) throw new Failure(formatProblem(problems[0]))
    if (factory.isolation !== 'container' || !factory.container)
      throw new Failure(`${paths.factoryYaml}: isolation is not "container"`)
    return factory.container
  }
  let text: string
  try {
    text = readFileSync(absPath(root, paths.settings), 'utf8')
  } catch {
    throw new Failure(`${paths.settings}: the file cannot be read`)
  }
  const settings = containerFromText(text)
  if ('problem' in settings) throw new Failure(`${paths.settings}: ${settings.problem}`)
  return settings.container
}

async function check(root: string): Promise<ContainerSettings> {
  if (process.platform === 'win32') throw new Failure('Container isolation needs macOS or Linux')
  const container = containerOf(root)
  const { image, allow } = container
  await checkDocker()
  if ((await docker(['image', 'inspect', '--format', '{{.Id}}', image])).code !== 0)
    throw new Failure(
      `Image ${image} not found. Build it (docker build -t ${image} .) or pull it (docker pull ${image})`,
    )
  if (allow.length > 0 && (await docker(['image', 'inspect', '--format', '{{.Id}}', PROXY_IMAGE])).code !== 0) {
    if ((await docker(['pull', '--quiet', PROXY_IMAGE])).code !== 0)
      throw new Failure(`Proxy image ${PROXY_IMAGE} could not be pulled. Run docker pull ${PROXY_IMAGE}`)
  }
  return container
}

// lstat, so a symlink left in place of the worktree cannot mount another folder of the host.
function worktreeOf(root: string, name: string): string {
  const layout = layoutAt(root, process.env)
  if (layout.problems.length > 0) throw new Failure(layout.problems[0])
  const folder = absPath(root, layout.paths.worktrees)
  const worktree = join(folder, name)
  const is = (path: string, kind: 'isDirectory' | 'isFile') => {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return stat !== undefined && stat[kind]()
  }
  if (!is(folder, 'isDirectory') || !is(worktree, 'isDirectory'))
    throw new Failure(`${worktree} is not a worktree folder`)
  if (!is(join(worktree, '.git'), 'isFile')) throw new Failure(`${worktree} has no .git file, so it is not a worktree`)
  if (!isMountablePath(worktree)) throw new Failure('the worktree path has a comma, a quote or a line break')
  return worktree
}

// The read-only `.git` protects the top of the worktree only. Git on the host also enters a repo below it, and runs the
// programs its config names. A command can make such a repo, so none may be there before or after one runs. Ignored
// folders count too: the command can write .gitignore.
function refuseNestedRepos(worktree: string): void {
  const slash = Buffer.from('/')
  const top = Buffer.from(worktree)
  const refuse = (path: Buffer, why: string) => {
    const shown = path.subarray(top.length + 1).toString('utf8').slice(0, 300)
    throw new Failure(`${why}: ${shown}. Remove it from the worktree`)
  }
  const folders = [top]
  for (let dir = folders.pop(); dir; dir = folders.pop()) {
    let entries
    try {
      // Bytes, because a name that is not UTF-8 would be changed, and its folder then silently missed.
      entries = readdirSync(dir, { withFileTypes: true, encoding: 'buffer' })
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      // Another command of this job may be deleting files right now.
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      return refuse(dir, 'a folder that cannot be searched for nested git repos')
    }
    for (const entry of entries) {
      const path = Buffer.concat([dir, slash, entry.name])
      const own = dir === top && entry.name.toString('latin1') === '.git'
      if (!own && isGitName(entry.name.toString('utf8')))
        refuse(path, 'nested git repo, whose config could run programs on the host')
      // False for a symlink, which is not followed.
      if (entry.isDirectory()) folders.push(path)
    }
  }
}

async function waitForProxy(proxy: string, stopped: () => boolean): Promise<void> {
  const deadline = Date.now() + PROXY_START_MS
  for (;;) {
    // State first: a proxy that ended between the two calls is seen as ended in the next round, with its last line.
    const state = await docker(['inspect', '--format', '{{.State.Running}}', proxy])
    const logs = (await docker(['logs', proxy])).out
    if (stopped()) return
    if (state.out.trim() !== 'true') throw new Failure(`the proxy did not start: ${lastLine(logs) || 'it ended'}`)
    if (logs.includes(LISTENING)) return
    if (Date.now() > deadline) throw new Failure('the proxy did not start in time')
    await new Promise(r => setTimeout(r, 100))
  }
}

async function run(root: string, job: string, command: string, worktreeName?: string): Promise<number> {
  if (!isJobId(job)) throw new Failure('--job is not a job id')
  if (worktreeName !== undefined && !isWorktreeName(worktreeName))
    throw new Failure('--worktree is not a worktree folder name')
  const container = await check(root)
  const worktree = worktreeOf(root, worktreeName ?? job)
  refuseNestedRepos(worktree)
  try {
    return await runContainer(container, job, worktree, command)
  } finally {
    // The container is gone here, so nothing writes any more. This failure replaces whatever the command's end was.
    refuseNestedRepos(worktree)
  }
}

async function runContainer(
  { image, allow }: ContainerSettings,
  job: string,
  worktree: string,
  command: string,
): Promise<number> {
  const uid = process.getuid?.() ?? 1000
  const gid = process.getgid?.() ?? 1000
  const suffix = randomBytes(8).toString('hex')
  const name = `factory-job-${suffix}`
  const proxy = `factory-proxy-${suffix}`
  const network = `factory-net-${suffix}`
  const withProxy = allow.length > 0

  let signal: NodeJS.Signals | undefined
  let onSignal = () => {}
  const stopped = () => signal !== undefined
  const codes = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const
  // The handlers stay until the end, so a second signal does not cut the clean-up short.
  for (const s of Object.keys(codes) as (keyof typeof codes)[])
    process.on(s, () => {
      signal ??= s
      onSignal()
    })

  try {
    if (withProxy) {
      if (!isMountablePath(__filename)) throw new Failure('the path of this script has a comma, a quote or a line break')
      // A signal waits for the step that is running, or the clean-up could miss what that step is about to create.
      const steps: [string, string[]][] = [
        ['could not create the network', networkArgs(network, job)],
        ['could not create the proxy', proxyContainerArgs({ name: proxy, job, script: __filename, uid, gid, allow })],
        ['could not connect the proxy', ['network', 'connect', network, proxy]],
        ['could not start the proxy', ['start', proxy]],
      ]
      for (const [what, args] of steps) if (!stopped()) await step(what, args)
      if (!stopped()) await waitForProxy(proxy, stopped)
    }
    let code: number | null = null
    if (!stopped()) {
      code = await new Promise<number | null>(done => {
        const args = jobContainerArgs({
          ...{ name, job, image, worktree, uid, gid, command },
          ...(withProxy ? { network: { name: network, proxy } } : {}),
        })
        const child = spawn('docker', args, { stdio: ['ignore', 'inherit', 'inherit'] })
        onSignal = () => child.kill('SIGKILL')
        child.on('error', () => done(null))
        child.on('close', done)
      })
      if (withProxy) await reportBlocked(proxy)
    }
    if (signal !== undefined) return codes[signal as keyof typeof codes]
    if (code === null) throw new Failure('docker run ended without an exit code')
    if (code === FAILED) throw new Failure('docker could not run the container, or the command itself exited 125')
    return code
  } finally {
    // `--rm` has removed the job container already, unless the run was cut short.
    await docker(['rm', '--force', '--volumes', name])
    if (withProxy) {
      await docker(['rm', '--force', '--volumes', proxy])
      await docker(['network', 'rm', network])
    }
  }
}

// After the command, so its output is not mixed with the reason a request of it failed.
async function reportBlocked(proxy: string): Promise<void> {
  const lines = (await docker(['logs', proxy])).out.split('\n').filter(l => l.startsWith('blocked '))
  for (const line of [...new Set(lines)].slice(0, 50)) say(`factory sandbox: ${line}`)
}

async function clean(job: string): Promise<void> {
  if (!isJobId(job)) throw new Failure('--job is not a job id')
  await checkDocker()
  const filter = ['--filter', `label=${JOB_LABEL}=${job}`]
  // Containers first: a network with a container on it cannot be removed.
  for (const [list, remove] of [
    [['ps', '--all', '--quiet'], ['rm', '--force', '--volumes']],
    [['network', 'ls', '--quiet'], ['network', 'rm']],
  ]) {
    const found = await docker([...list, ...filter])
    if (found.code !== 0) throw new Failure(`could not list what the job left: ${lastLine(found.out)}`)
    const ids = found.out.split('\n').filter(id => /^[0-9a-f]+$/.test(id))
    if (ids.length > 0) await step('could not remove what the job left', [...remove, ...ids])
  }
}

function proxy(allow: string[]): void {
  if (allow.length === 0 || !allow.every(isAllowEntry)) throw new Failure('proxy needs allowed host names')
  const server = createProxy(
    allow,
    (host, port) => net.connect({ host, port }),
    line => console.log(line),
  )
  server.on('error', e => {
    console.log(e.message)
    process.exit(1)
  })
  server.listen(PROXY_PORT, '0.0.0.0', () => console.log(LISTENING))
}

// One line whatever it holds: a settings key or a Docker message may have a line break.
function say(line: string): void {
  process.stderr.write(line.replace(/[\u0000-\u001f\u007f]+/g, ' ') + '\n')
}

const USAGE =
  "usage: sandbox.cjs check --root <repo root> [--job <id>] [--worktree <name>] | run --root <repo root> --job <id> [--worktree <name>] -- '<command>' | clean --job <id>"

// The options before `--`, each exactly once, and what comes after it.
function parseArgs(args: string[], names: string[]): { options: string[]; rest: string[] } {
  const end = args.indexOf('--')
  const flags = end < 0 ? args : args.slice(0, end)
  const options = names.map(name => {
    const i = flags.indexOf(name)
    return i >= 0 && i % 2 === 0 ? (flags[i + 1] ?? '') : ''
  })
  if (flags.length !== names.length * 2 || options.includes('')) throw new Failure(USAGE)
  return { options, rest: end < 0 ? [] : args.slice(end + 1) }
}

function flagsOf(args: string[]): string[] {
  const end = args.indexOf('--')
  return end < 0 ? args : args.slice(0, end)
}

async function main([name, ...args]: string[]): Promise<number> {
  if (name === 'proxy') {
    proxy(args)
    return 0
  }
  if (name === 'check') {
    const flags = flagsOf(args)
    const withJob = flags.includes('--job')
    const withWorktree = flags.includes('--worktree')
    if (withWorktree && !withJob) throw new Failure(USAGE)
    const names = withWorktree ? ['--root', '--job', '--worktree'] : withJob ? ['--root', '--job'] : ['--root']
    const { options, rest } = parseArgs(args, names)
    if (rest.length > 0) throw new Failure(USAGE)
    const root = resolve(options[0])
    if (withJob && !isJobId(options[1])) throw new Failure('--job is not a job id')
    const worktreeName = withWorktree ? options[2] : undefined
    if (worktreeName !== undefined && !isWorktreeName(worktreeName))
      throw new Failure('--worktree is not a worktree folder name')
    await check(root)
    if (withJob) refuseNestedRepos(worktreeOf(root, worktreeName ?? options[1]))
    return 0
  }
  if (name === 'run') {
    const withWorktree = flagsOf(args).includes('--worktree')
    const names = withWorktree ? ['--root', '--job', '--worktree'] : ['--root', '--job']
    const { options, rest } = parseArgs(args, names)
    if (rest.length !== 1 || rest[0].trim() === '') throw new Failure(USAGE)
    const worktreeName = withWorktree ? options[2] : undefined
    return run(resolve(options[0]), options[1], rest[0], worktreeName)
  }
  if (name === 'clean') {
    const { options, rest } = parseArgs(args, ['--job'])
    if (rest.length > 0) throw new Failure(USAGE)
    await clean(options[0])
    return 0
  }
  throw new Failure(USAGE)
}

const argv = process.argv.slice(2)
main(argv).then(
  code => (process.exitCode = code),
  e => {
    const message = e instanceof Error ? e.message : String(e)
    // The orchestrator copies the line of `check` into the job's note as it is.
    say(argv[0] === 'check' ? message : `factory sandbox: ${message}`)
    process.exitCode = FAILED
  },
)
