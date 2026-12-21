// The proxy container's program: the only way out of a job's internal network. It lets through the hosts it was
// started with and answers 403 to everything else. TLS is tunnelled, never opened.

import * as http from 'node:http'
import type { Duplex } from 'node:stream'
import { proxyDecision } from '../src/isolation'

// Injected, so a test can keep the connections on loopback.
export type Connect = (host: string, port: number) => Duplex

// Headers that belong to one hop, plus Host, which is rebuilt from the target that was checked.
const NOT_FORWARDED = new Set(['host', 'connection', 'proxy-connection', 'proxy-authorization', 'keep-alive', 'upgrade'])

export function createProxy(allow: readonly string[], connect: Connect, log: (line: string) => void): http.Server {
  const blocked = (d: { target: string; reason: string }) => {
    const line = `blocked ${d.target} (${d.reason})`
    log(line)
    return `factory sandbox: ${line}\n`
  }

  const server = http.createServer((req, res) => {
    const d = proxyDecision(req.method ?? '', req.url ?? '', allow)
    if (!d.ok) {
      res.writeHead(403, { 'content-type': 'text/plain', connection: 'close' }).end(blocked(d))
      return
    }
    const headers: http.OutgoingHttpHeaders = { host: d.host, connection: 'close' }
    for (const [name, value] of Object.entries(req.headers)) if (!NOT_FORWARDED.has(name)) headers[name] = value
    const upstream = http.request({
      method: req.method,
      path: d.path,
      headers,
      createConnection: () => connect(d.host, d.port),
    })
    upstream.on('response', answer => {
      const { connection: _, 'keep-alive': __, ...rest } = answer.headers
      res.writeHead(answer.statusCode ?? 502, rest)
      answer.on('error', () => res.destroy())
      answer.pipe(res)
    })
    upstream.on('error', () => {
      if (res.headersSent) res.destroy()
      else res.writeHead(502, { connection: 'close' }).end(`factory sandbox: could not reach ${d.host}\n`)
    })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  })

  server.on('connect', (req: http.IncomingMessage, client: Duplex, head: Buffer) => {
    client.on('error', () => client.destroy())
    const d = proxyDecision('CONNECT', req.url ?? '', allow)
    if (!d.ok) {
      const body = blocked(d)
      client.end(`HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: ${body.length}\r\n\r\n${body}`)
      return
    }
    let open = false
    const upstream = connect(d.host, d.port)
    upstream.once('connect', () => {
      open = true
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.on('error', () => {
      if (open) client.destroy()
      else client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    })
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => open && client.end())
  })

  return server
}
