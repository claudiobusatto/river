#!/usr/bin/env node
// Copies the built engine from a checkout of its source project into core/. Maintainers only: that source is not
// published yet.
//
// Transitional: the engine (factory.cjs, sandbox.cjs, factory.schema.json) is still built from TypeScript sources in
// a separate project until they move here (see docs/roadmap.md). By default only those engine artifacts are
// refreshed, so prompt and skill edits made in river are never overwritten. `--all` does the full first import.
//
//   node scripts/import-engine.mjs <path/to/engine-source> [--all]
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const all = args.includes('--all')
const path = args.find(a => !a.startsWith('--'))
if (!path) {
  console.error('usage: node scripts/import-engine.mjs <path/to/engine-source> [--all]')
  process.exit(1)
}
const ext = resolve(path)

// Harness folder in the source project -> harness folder in core/.
const HARNESSES = { '.claude': 'claude', '.opencode': 'opencode' }
const ENGINE = ['skills/factory/scripts', 'skills/factory/factory.schema.json']
const FULL = ['agents', 'skills/factory', 'commands']

if (!existsSync(join(ext, '.claude/skills/factory/SKILL.md'))) {
  console.error(`${ext} is not an engine source checkout (no .claude/skills/factory/SKILL.md)`)
  process.exit(1)
}

for (const [from, to] of Object.entries(HARNESSES)) {
  for (const rel of all ? FULL : ENGINE) {
    const src = join(ext, from, rel)
    if (!existsSync(src)) continue
    const dest = join(root, 'core', to, rel)
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(src, dest, { recursive: true })
    console.log(`${from}/${rel} -> core/${to}/${rel}`)
  }
}

const git = (...a) => execFileSync('git', ['-C', ext, ...a], { encoding: 'utf8' }).trim()
const provenance = {
  source: 'engine',
  commit: git('rev-parse', 'HEAD'),
  version: JSON.parse(execFileSync('node', ['-p', 'JSON.stringify(require("./package.json").version)'], { cwd: ext, encoding: 'utf8' })),
  dirty: git('status', '--porcelain', '.claude', '.opencode') !== '',
  scope: all ? 'all' : 'engine',
  importedAt: new Date().toISOString(),
}
writeFileSync(join(root, 'core', 'PROVENANCE.json'), JSON.stringify(provenance, null, 2) + '\n')
console.log(`core/PROVENANCE.json: engine ${provenance.version} @ ${provenance.commit.slice(0, 7)}`)
