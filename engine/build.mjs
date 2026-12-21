// Builds the engine scripts that ship with the /factory skill, once for each harness:
//   scripts/factory-cli.ts -> core/<harness>/skills/factory/scripts/factory.cjs
//   scripts/sandbox-cli.ts -> core/<harness>/skills/factory/scripts/sandbox.cjs
// The output is committed, because repos get the skill by copying it, with no build and no install step. It is never
// minified, so a reviewer can read it. `--check` writes nothing and exits 1 when a committed file is stale.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const root = dirname(fileURLToPath(import.meta.url))
const HARNESSES = ['claude', 'opencode']

function yamlLicence() {
  const yaml = join(root, 'node_modules/yaml')
  const { version } = JSON.parse(readFileSync(join(yaml, 'package.json'), 'utf8'))
  return [
    `Includes yaml ${version} (https://eemeli.org/yaml), under this licence:`,
    '',
    ...readFileSync(join(yaml, 'LICENSE'), 'utf8').trim().split(/\r?\n/),
  ]
}

async function bundle(source, options = {}) {
  const banner = [`Generated from engine/${source} by \`npm run build\` in engine/. Do not edit.`, '', ...yamlLicence()]
  const { outputFiles } = await esbuild.build({
    absWorkingDir: root,
    entryPoints: [source],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    banner: { js: banner.map(line => `// ${line}`.trimEnd()).join('\n') },
    logLevel: 'warning',
    ...options,
  })
  return outputFiles[0].text
}

const built = {
  'factory.cjs': await bundle('scripts/factory-cli.ts'),
  'sandbox.cjs': await bundle('scripts/sandbox-cli.ts', { charset: 'utf8' }),
}

const read = file => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

const check = process.argv.includes('--check')
let stale = 0
for (const harness of HARNESSES) {
  for (const [name, text] of Object.entries(built)) {
    const rel = `core/${harness}/skills/factory/scripts/${name}`
    const file = join(root, '..', rel)
    if (read(file) === text) continue
    stale++
    if (!check) writeFileSync(file, text)
    console.log(check ? `${rel} is stale: run npm run build in engine/ and commit it` : `built ${rel}`)
  }
}
if (check && stale > 0) process.exitCode = 1
