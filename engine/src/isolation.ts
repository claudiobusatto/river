// Container isolation (`isolation` and `container` in factory/settings.json): the validation that the extension and the
// skill's sandbox script share, and the pure decisions of that script. It is bundled into the webview through
// settings.ts, so it imports no `vscode` and no Node module.

export type Isolation = 'worktree' | 'container'

export interface ContainerSettings {
  image: string
  // Host names the container may reach, lower case. Empty means no network at all.
  allow: string[]
}

export const MAX_ALLOW = 50
export const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/

const ISOLATION_RULE = 'must be "worktree" or "container"'
const IMAGE_RULE = 'must be a Docker image name, such as "my-app-dev"'
export const ISOLATION_PROBLEM = `isolation ${ISOLATION_RULE}`
export const IMAGE_PROBLEM = `container.image ${IMAGE_RULE}`

export const CONTAINER_KEYS = ['image', 'allow'] as const

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const LOCAL_TLDS = ['local', 'internal', 'localhost']

// A public DNS name, already in lower case. A last label that is a number (also `0x7f`) would make it an IP address.
function isHostName(host: string): boolean {
  if (host.length > 253) return false
  const labels = host.split('.')
  const last = labels[labels.length - 1]
  if (labels.length < 2 || !labels.every(l => LABEL.test(l))) return false
  return !/^(?:\d+|0x[0-9a-f]*)$/.test(last) && !LOCAL_TLDS.includes(last)
}

export function isAllowEntry(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const s = v.toLowerCase()
  return isHostName(s.startsWith('*.') ? s.slice(2) : s)
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

interface IsolationResult<Problem> {
  isolation?: Isolation
  container?: ContainerSettings
  problems: Problem[]
}

// The one validation of both keys, over the parsed file. Problems name the key and never the value, and keep its path
// apart, because src/factoryfile.ts looks up its line. `container` is returned only when all of it is valid, so nobody
// runs with half an allowlist.
export function checkIsolation(data: Record<string, unknown>): IsolationResult<{ path: string; message: string }> {
  const problems: { path: string; message: string }[] = []
  const problem = (path: string, message: string) => problems.push({ path, message })
  const out: { isolation?: Isolation; container?: ContainerSettings } = {}
  if ('isolation' in data) {
    if (data.isolation === 'worktree' || data.isolation === 'container') out.isolation = data.isolation
    else problem('isolation', ISOLATION_RULE)
  }
  if (!('container' in data)) {
    if (out.isolation === 'container') problem('container.image', 'is required when isolation is "container"')
    return { ...out, problems }
  }
  const c = data.container
  if (!isObject(c)) {
    problem('container', 'must be an object with an image')
    return { ...out, problems }
  }

  const before = problems.length
  for (const key of Object.keys(c))
    if (!(CONTAINER_KEYS as readonly string[]).includes(key))
      problem(`container.${key}`, `is not a known key (${CONTAINER_KEYS.join(', ')})`)
  if (typeof c.image !== 'string' || !IMAGE.test(c.image)) problem('container.image', IMAGE_RULE)
  const allow: string[] = []
  if ('allow' in c) {
    if (!Array.isArray(c.allow)) problem('container.allow', 'must be an array of host names')
    else if (c.allow.length > MAX_ALLOW) problem('container.allow', `has more than ${MAX_ALLOW} entries`)
    else
      c.allow.forEach((host: unknown, i) => {
        if (isAllowEntry(host)) allow.push(host.toLowerCase())
        else problem(`container.allow[${i}]`, 'is not a host name such as registry.npmjs.org or *.example.com')
      })
  }
  if (problems.length === before) out.container = { image: c.image as string, allow }
  return { ...out, problems }
}

// The same, with each problem as the text that a person reads.
export function parseIsolation(data: Record<string, unknown>): IsolationResult<string> {
  const { problems, ...rest } = checkIsolation(data)
  return { ...rest, problems: problems.map(p => `${p.path} ${p.message}`) }
}

// What the script runs with. It fails closed: anything but a valid `"isolation": "container"` is a problem.
export function containerFromText(text: string): { container: ContainerSettings } | { problem: string } {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    // The parser's own message can quote the file, so it is left out.
    return { problem: 'not valid JSON' }
  }
  if (!isObject(data)) return { problem: 'the top level must be a JSON object' }
  const { isolation, container, problems } = parseIsolation(data)
  if (problems.length > 0) return { problem: problems[0] }
  if (isolation !== 'container' || !container) return { problem: 'isolation is not "container"' }
  return { container }
}

// An exact name, or `*.` for any depth of subdomain but not the domain itself.
export function hostAllowed(host: string, allow: readonly string[]): boolean {
  const h = host.toLowerCase()
  if (!isHostName(h)) return false
  return allow.some(entry => {
    const e = entry.toLowerCase()
    return e.startsWith('*.') ? h.endsWith(e.slice(1)) : h === e
  })
}

export type ProxyDecision =
  | { ok: true; host: string; port: 80 | 443; path: string }
  // `target` is what the person reads, so it is cut down to the characters of a host and port.
  | { ok: false; target: string; reason: string }

// Decides from the request target only. The Host header is the client's claim and is never looked at.
export function proxyDecision(method: string, target: string, allow: readonly string[]): ProxyDecision {
  const refuse = (host: string, reason: string): ProxyDecision => ({
    ok: false,
    target: host.replace(/[^A-Za-z0-9.:[\]_-]/g, '').slice(0, 260) || 'unknown target',
    reason,
  })
  if (method === 'CONNECT') {
    const m = /^([^:]+):(\d+)$/.exec(target)
    if (!m) return refuse(target, 'not a host name and port')
    if (!hostAllowed(m[1], allow)) return refuse(target, 'not in container.allow')
    if (m[2] !== '443') return refuse(target, 'only port 443 is allowed for CONNECT')
    return { ok: true, host: m[1].toLowerCase(), port: 443, path: '' }
  }
  let url: URL
  try {
    url = new URL(target)
  } catch {
    return refuse('', 'not a proxy request')
  }
  if (url.protocol !== 'http:' || url.username !== '' || url.password !== '')
    return refuse(url.host, 'only plain http:// and CONNECT are allowed')
  if (!hostAllowed(url.hostname, allow)) return refuse(url.host, 'not in container.allow')
  if (url.port !== '') return refuse(url.host, 'only port 80 is allowed for http://')
  return { ok: true, host: url.hostname, port: 80, path: url.pathname + url.search }
}

const JOB_ID = /^\d{3,}-[a-z0-9][a-z0-9-]{0,99}$/

export function isJobId(v: string): boolean {
  return JOB_ID.test(v)
}

// A direct child folder name of the worktrees folder, such as `<job-id>-base`. Never a path, a traversal or a
// name with a separator, a control character or `..`.
export function isWorktreeName(v: string): boolean {
  return (
    v.length > 0 &&
    v.length <= 200 &&
    v !== '.' &&
    !v.includes('..') &&
    !/[\/\\\u0000-\u001f\u007f]/.test(v)
  )
}

// `--mount` is a comma-separated list with CSV quoting, so these characters could add an option to it.
export function isMountablePath(path: string): boolean {
  return path.startsWith('/') && !/[,"\r\n]/.test(path)
}

// A name that git takes for a repo's `.git` on some host: macOS ignores case, and HFS+ also these invisible characters.
export function isGitName(name: string): boolean {
  return name.replace(/[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g, '').toLowerCase() === '.git'
}

export const PROXY_PORT = 3128
// Pinned by digest: this container is the only way out, so it must not change under a moving tag.
export const PROXY_IMAGE =
  'node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400'
export const JOB_LABEL = 'factory.job'

// Docker adds the proxy settings of ~/.docker/config.json, which may hold a password, to every container that does not
// set them itself. So each one is always set, also when it is empty.
function proxyEnv(proxyUrl: string): string[] {
  const values: Record<string, string> = {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    FTP_PROXY: '',
    // The project's own tests may talk to a server they started in the same container.
    NO_PROXY: proxyUrl ? 'localhost,127.0.0.1,::1' : '',
  }
  return Object.entries(values).flatMap(([k, v]) => ['--env', `${k}=${v}`, '--env', `${k.toLowerCase()}=${v}`])
}

const LOCKED_DOWN = ['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pull', 'never']

export interface JobContainer {
  name: string
  job: string
  image: string
  worktree: string
  uid: number
  gid: number
  command: string
  // The internal network and the proxy on it. Without it the container has no network.
  network?: { name: string; proxy: string }
}

export function jobContainerArgs(c: JobContainer): string[] {
  const gitFile = `${c.worktree}/.git`
  return [
    'run',
    '--rm',
    '--init',
    ...LOCKED_DOWN,
    ...['--pids-limit', '4096'],
    ...['--user', `${c.uid}:${c.gid}`],
    ...['--name', c.name],
    ...['--label', `${JOB_LABEL}=${c.job}`],
    ...['--workdir', c.worktree],
    ...['--mount', `type=bind,source=${c.worktree},target=${c.worktree}`],
    // Read-only, so a command cannot point the worktree at a repo of its own, whose config git would run on the host.
    ...['--mount', `type=bind,source=${gitFile},target=${gitFile},readonly`],
    ...(c.network ? ['--network', c.network.name, '--dns', '127.0.0.1'] : ['--network', 'none']),
    ...['--env', 'HOME=/tmp'],
    ...proxyEnv(c.network ? `http://${c.network.proxy}:${PROXY_PORT}` : ''),
    ...['--entrypoint', 'sh'],
    c.image,
    '-c',
    c.command,
  ]
}

// `--internal` removes the route out. Without an address for the host on that network, the host's own services cannot
// be reached through its gateway either.
export function networkArgs(name: string, job: string): string[] {
  return [
    ...['network', 'create', '--internal', '--opt', 'com.docker.network.bridge.inhibit_ipv4=true'],
    ...['--label', `${JOB_LABEL}=${job}`, name],
  ]
}

export function proxyContainerArgs(p: {
  name: string
  job: string
  script: string
  uid: number
  gid: number
  allow: readonly string[]
}): string[] {
  return [
    'create',
    ...LOCKED_DOWN,
    '--read-only',
    ...['--pids-limit', '256'],
    // The host user can read the script whatever its mode is. Root cannot be that user.
    ...['--user', p.uid === 0 ? '1000:1000' : `${p.uid}:${p.gid}`],
    ...['--name', p.name],
    ...['--label', `${JOB_LABEL}=${p.job}`],
    ...['--network', 'bridge'],
    ...['--mount', `type=bind,source=${p.script},target=/sandbox.cjs,readonly`],
    ...proxyEnv(''),
    ...['--entrypoint', 'node'],
    PROXY_IMAGE,
    '/sandbox.cjs',
    'proxy',
    ...p.allow,
  ]
}
