// Runs the sandbox proxy under Node, its real runtime (Bun's http client ignores `createConnection`), with every
// connection kept on loopback. Arguments: the port that stands for 443, then the one for 80. Prints what happens.
import * as net from 'node:net'
import { createProxy } from '../../scripts/sandbox-proxy'

const [tls, plain] = process.argv.slice(2).map(Number)
const server = createProxy(
  ['ok.example.com'],
  (host, port) => {
    console.log(`connect ${host}:${port}`)
    return net.connect({ host: '127.0.0.1', port: port === 443 ? tls : plain })
  },
  line => console.log(line),
)
server.listen(0, '127.0.0.1', () => console.log(`port ${(server.address() as net.AddressInfo).port}`))
