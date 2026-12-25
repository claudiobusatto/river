// The skill's script: checks factory/factory.yaml, prints what it resolves to, prints a worker's prompt, traces
// acceptance evidence, or writes the YAML from factory/settings.json. `npm run build` bundles it, with the `yaml`
// library, into .claude/skills/factory/scripts/factory.cjs and its OpenCode copy, so a user's repo installs nothing.
// Only `migrate`, `intake-add`, `save-plan`, `learn`, `record-score` and `score-error` write files. It sets process.exitCode and lets Node end, so piped output is never cut off.
import { createHash } from 'node:crypto'
import { closeSync, constants, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { inflateSync } from 'node:zlib'
import { absPath } from '../src/layout'
import { layoutAt } from '../src/layoutfile'
import { classifyInfra } from '../src/checkgate'
import { formatAcceptanceProblem, traceAcceptance } from '../src/acceptance'
import { parseJobFile } from '../src/board'
import { DISMISSED_FILE, findingsGate, parseDismissed, trackFindings } from '../src/findings'
import { isShotFile, pairShots } from '../src/shots'
import {
  A11Y_IMPACTS,
  MAX_UI_A11Y_TEXT,
  MAX_UI_TEXT,
  isUiSlug,
  parseUiReport,
  uiChecksStatus,
  type A11yIssue,
  type A11yImpact,
  type UiScan,
} from '../src/uireport'
import { alwaysEscalateAt } from '../src/reposettings'
import { parseNumstatInput, riskFromSnapshot, type RiskRoundSnapshot } from '../src/risk'
import { isSafeRetroJobId, mergeLearnings, parseRetro, retroDue } from '../src/retro'
import { selectScenarios } from '../src/scenarios'
import {
  isFinishedStage,
  isScorerName,
  parseScoreResult,
  parseScorer,
  selectDueScorers,
  validateScorers,
  type Scorer,
  type ScorerProblem,
  type ScorerSource,
  type ScorerTarget,
} from '../src/scorers'
import { workerPrompt } from '../src/contract'
import { formatProblem, inspectFactory } from '../src/factoryfile'
import { runLanding } from '../src/landingrun'
import { addIntakeItems, intakeFile, isIntakeName, readIntake, INTAKE_NAME_PROBLEM, type Intake } from '../src/intake'
import { migrate } from '../src/migrate'
import { readJobPlan, savePlan } from '../src/planfile'
import { runPrReplies, runPrReply, runPrThreads } from '../src/prthreads'
import { nextStep, planFromFactory } from '../src/stageplan'

const USAGE = `Usage: node factory.cjs <command> [worker] [repo root]
  (prompt takes the worker name first: node factory.cjs prompt <worker> [repo root] [--job <job id>])

Commands:
  validate               check factory/factory.yaml and the worker files: exit 0 when valid, 1 when not
  plan                   print the resolved factory as JSON, with its stages (built-in, or from stages in the file) as \`stages\`
  prompt <worker> [root] print the prompt of one worker: its body, then the factory's contract. Exit 1 and nothing on
                         stdout when the factory has a problem, the worker does not exist or it has no body.
                         With --job <job id> the worker comes from that job's plan.json
  save-plan <job id> [root]  write factory/jobs/<job id>/plan.json from the factory. Never overwrites: exit 1 when it exists
  job-plan <job id> [root]   print the plan the job uses as JSON: its plan.json, else the built-in stages. Writes nothing
  next <job id> [root]   read the facts of the step that ended as one JSON object on stdin, print the next stage as one
                         line of JSON ({next, reason, round, checkFixes, and reworksLeft or reworkCounts, gate}). Writes nothing
  check-infra <exit code>  read a failed check's output on stdin, print one line {"kind":"missing-tool"|"disk-full"|
                         "network"|null} for the checks gate. Writes nothing
  migrate                write factory/factory.yaml and factory/workers/ from factory/settings.json, which stays as it is
  trace <job id> [root]  report missing or malformed numbered acceptance evidence
  findings <job id> [root]  print the job's tracked findings, effective verdicts, problems and open findings as one
                         JSON object {round, verdicts, problems, open} on stdout. Writes nothing
  risk <job id> [root]   print the job's risk as one JSON object {level, reasons} on stdout, from its files and the
                         repo settings; reads git diff --numstat from stdin. Writes nothing
  retro-due <job id> <stage> [root]  print {"due": true|false} for the job's retro at that stage; read-only
  learn <job id> [root]  merge the job's retro.md lessons into the configured learnings file and print
                         {ok, stage, category, lessons, added, total, problems} as JSON
  ui-report <job id> [root]  print the newest ui round's objective UI evidence as one JSON object
                         {round, outcome, notTaken?, problems, changes, screens} on stdout. Writes nothing
  ui-checks <job id> <round> [root]  run the browser checks the ui-reviewer uses while each preview is up: reads one JSON
                         object {side, port, screens} on stdin, scans console errors and axe-core violations with the
                         project's own Playwright and axe-core, and on the after side writes shots/report.json
  scenarios [root]       list the scenario files that match the changed repo-relative paths read from stdin, one per
                         line, as one JSON object {selected, problems} on stdout; exit 1 when there are problems
  scorers [root]         validate factory/scorers/<name>/scorer.md and print the valid scorers and problems as JSON;
                         exit 1 when there are problems, 0 with empty lists when the scorers folder is missing
  score-plan <job id> [root]  print the due scorers of a finished job with their target artifact paths and output
                         path as one JSON object {finished, scorers, problems}; read-only
  record-score <job id> <scorer> [root]  validate the scorer's result file and rewrite it as canonical JSON with the
                         scorer version; prints {ok, label, score, version} or {ok:false, problems} and writes nothing
  score-error <job id> <scorer> [root]  record an error result for a malformed or missing result file as JSON
  intake <name> [root]   check factory/intakes/<name>/intake.md and print it as one JSON object
                         {name, schedule, to, maxItems, enabled, prompt, model?}. Exit 1 with the problems when not valid
  intake-add <name> [root]  read {"items": [{"title", "details"}]} on stdin and add them to the backlog, in Ideas or in the
                         queue as the intake says; prints {added, skipped}. The caller holds the factory lock
  landing <verb> <job id> [root]  the landing queue: approved jobs land one at a time, in approval order. \`join [--resume]\`
                         queues a job, \`take [--wait <seconds>]\` asks for the turn, \`inspect\` prints the facts for
                         \`next\`, \`diff\` prints what a conflict resolution changed, \`leave\` gives up the place and the turn.
                         One JSON object on stdout (\`diff\`: the diff text), errors on stderr with exit 1
  paths [root]           print the resolved factory paths (factory.factoryDir and factory.paths) as JSON
  pr-threads <job id> [root]  snapshot the eligible unresolved review threads of a pr-open job's pull request into
                         threads.json and threads.md and print the summary JSON
  pr-replies <job id> [root]  validate build.md's ## Thread responses and write thread-replies.json; never runs gh
  pr-reply <job id> [root]  post one factory reply per pending thread from thread-replies.json; never resolves a thread

The repo root is the current directory when left out. Paths are configured in .vscode/settings.json
(factory.factoryDir, factory.paths) or with the FACTORY_DIR and FACTORY_PATHS environment variables.`

const [command, ...rawArgs] = process.argv.slice(2)
// `--job <id>` belongs to `prompt` only.
let jobFlag: string | undefined
const args = [...rawArgs]
const flagAt = args.indexOf('--job')
if (command === 'prompt' && flagAt !== -1) {
  jobFlag = args[flagAt + 1]
  args.splice(flagAt, jobFlag === undefined ? 1 : 2)
}
// `prompt` has the worker first, and the job commands the job id first, so the repo root is the second argument.
const firstIsName =
  command === 'prompt' ||
  command === 'intake' ||
  command === 'intake-add' ||
  command === 'save-plan' ||
  command === 'job-plan' ||
  command === 'next' ||
  command === 'check-infra' ||
  command === 'findings' ||
  command === 'risk' ||
  command === 'retro-due' ||
  command === 'learn' ||
  command === 'ui-report' ||
  command === 'pr-threads' ||
  command === 'pr-replies' ||
  command === 'pr-reply' ||
  command === 'score-plan' ||
  command === 'record-score' ||
  command === 'score-error'
const [worker, ...afterWorker] = firstIsName ? args : [undefined, ...args]
const secondName = command === 'retro-due' || command === 'record-score' || command === 'score-error' ? afterWorker[0] : undefined
const [root = '.', ...extra] =
  command === 'retro-due' || command === 'record-score' || command === 'score-error' ? afterWorker.slice(1) : afterWorker
const retroStage = command === 'retro-due' ? secondName : undefined

// On stderr, so stdout holds the plan and nothing else.
const note = (text: string) => console.error(`note: ${text}`)

const SCORER_LINK = 'is a symbolic link, which is not followed: use a real file or folder inside the repo'
const SCORER_UNREADABLE = 'could not be read'

const layout = layoutAt(root, process.env)
const paths = layout.paths

if (command === 'trace') runTrace(args)
// Deferred one tick so every module binding (the imported parser, its limits) is initialized before it runs.
else if (command === 'ui-checks') void Promise.resolve().then(() => runUiChecks(args))
else if (command === 'landing') printLanding()
else if (command === 'check-infra') runCheckInfra(worker, afterWorker.length)
else if (extra.length > 0 || (jobFlag === undefined && flagAt !== -1)) usage()
else if (command === 'paths' && worker === undefined && !firstIsName && args.length <= 1) runPaths()
else if (layout.problems.length > 0) {
  for (const problem of layout.problems) console.error(problem)
  process.exitCode = 1
} else if (command === 'validate' || command === 'plan') inspect(command)
else if (command === 'prompt' && worker !== undefined) runPrompt(worker, jobFlag)
else if (command === 'save-plan' && worker !== undefined) runSavePlan(worker)
else if (command === 'job-plan' && worker !== undefined) runJobPlan(worker)
else if (command === 'next' && worker !== undefined) runNext(worker)
else if (command === 'findings' && worker !== undefined) runFindings(worker)
else if (command === 'risk' && worker !== undefined) runRisk(worker)
else if (command === 'retro-due' && worker !== undefined && retroStage !== undefined) runRetroDue(worker, retroStage)
else if (command === 'learn' && worker !== undefined) runLearn(worker)
else if (command === 'ui-report' && worker !== undefined) runUiReport(worker)
else if (command === 'pr-threads' && worker !== undefined) reportPrResult(runPrThreads(root, paths, worker), 'pr-threads')
else if (command === 'pr-replies' && worker !== undefined) reportPrResult(runPrReplies(root, paths, worker), 'pr-replies')
else if (command === 'pr-reply' && worker !== undefined) reportPrResult(runPrReply(root, paths, worker), 'pr-reply')
else if (command === 'migrate') runMigrate()
else if (command === 'intake' && worker !== undefined) runIntake(worker)
else if (command === 'intake-add' && worker !== undefined) runIntakeAdd(worker)
else if (command === 'scenarios') runScenarios()
else if (command === 'scorers') runScorers()
else if (command === 'score-plan' && worker !== undefined) runScorePlan(worker)
else if (command === 'record-score' && worker !== undefined && secondName !== undefined) runRecordScore(worker, secondName)
else if (command === 'score-error' && worker !== undefined && secondName !== undefined) runScoreError(worker, secondName)
else usage()

function runPaths() {
  for (const problem of layout.problems) note(problem)
  console.log(JSON.stringify(paths, null, 2))
}

// The intake when it is valid; its problems go to stderr otherwise.
function intakeAt(name: string): Intake | undefined {
  const found = readIntake(root, paths, name)
  if (found?.intake) return found.intake
  process.exitCode = 1
  if (!isIntakeName(name)) console.error(`intake ${JSON.stringify(name)}: the name ${INTAKE_NAME_PROBLEM}`)
  else if (!found) console.error(`${intakeFile(paths, name)} does not exist`)
  else for (const problem of found.problems) console.error(`${found.file}: ${problem}`)
  return undefined
}

function runIntake(name: string) {
  const intake = intakeAt(name)
  if (intake) console.log(JSON.stringify(intake, null, 2))
}

function runIntakeAdd(name: string) {
  const intake = intakeAt(name)
  if (!intake) return
  const file = absPath(root, paths.backlog)
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new Error(`${paths.backlog} is not a plain file`)
    const old = stat ? readFileSync(file, 'utf8') : '# Backlog\n'
    const result = addIntakeItems(old, intake, JSON.parse(readFileSync(0, 'utf8')))
    if ('error' in result) throw new Error(result.error)
    if (result.added.length > 0) writeFileSync(file, result.text)
    console.log(JSON.stringify({ added: result.added, skipped: result.skipped }, null, 2))
  } catch (e) {
    console.error(`intake-add: ${e instanceof Error ? e.message : String(e)}`)
    process.exitCode = 1
  }
}

function printLanding() {
  const result = runLanding(args)
  if (result.ok) process.stdout.write(result.stdout)
  else {
    console.error(`landing: ${result.error ?? 'failed'}`)
    process.exitCode = 1
  }
}

function usage() {
  console.error(USAGE)
  process.exitCode = 1
}

// Prints one JSON summary on stdout, or one safe `<command>: <reason>` line on stderr with exit 1.
function reportPrResult(result: ReturnType<typeof runPrThreads>, prefix: string) {
  if (!result.ok) {
    console.error(`${prefix}: ${result.error ?? 'failed'}`)
    process.exitCode = result.code ?? 1
    return
  }
  console.log(JSON.stringify(result.summary))
}

function inspect(what: 'validate' | 'plan') {
  const { factory, problems, notices } = inspectFactory(root, paths)
  for (const p of problems) console.error(formatProblem(p))
  for (const p of notices) note(formatProblem(p))
  if (!factory) process.exitCode = 1
  else if (what === 'plan') {
    const plan = planFromFactory(factory)
    const printed: Record<string, unknown> = {
      ...factory,
      stages: plan.stages,
      ...(plan.start !== undefined ? { start: plan.start } : {}),
    }
    // A custom plan replaces the reviewers list, so printing the built-in default beside its stages would mislead.
    if (factory.stages !== undefined) delete printed.reviewers
    console.log(JSON.stringify(printed, null, 2))
  } else console.log(`${paths.factoryYaml} is valid`)
}

// Never prints a prompt for a factory that has a problem: a job must not run on half of what its repo wrote.
function runPrompt(name: string, job: string | undefined) {
  if (job !== undefined) return runJobPrompt(name, job)
  const { factory, problems } = inspectFactory(root, paths)
  for (const p of problems) console.error(formatProblem(p))
  if (!factory) {
    process.exitCode = 1
    return
  }
  printPrompt(factory, name)
}

function printPrompt(factory: Parameters<typeof workerPrompt>[0], name: string) {
  const result = workerPrompt(factory, name)
  if ('error' in result) {
    console.error(`worker ${JSON.stringify(name)} ${result.error}`)
    process.exitCode = 1
  } else process.stdout.write(result.text)
}

// The workers come from the job's own plan.json, so an edit of a worker file never reaches a job that exists. A job
// without a plan.json runs as today, on the files of the repo.
function runJobPrompt(name: string, job: string) {
  const planned = readJobPlan(root, job, paths)
  if ('errors' in planned) return fail(planned.errors)
  if (planned.saved) return printPrompt({ workers: planned.plan.workers }, name)
  const { factory, problems } = inspectFactory(root, paths)
  for (const p of problems) console.error(formatProblem(p))
  if (!factory) process.exitCode = 1
  else printPrompt(factory, name)
}

function fail(errors: string[]) {
  for (const error of errors) console.error(error)
  process.exitCode = 1
}

function runSavePlan(job: string) {
  const result = savePlan(root, job, paths)
  if ('errors' in result) return fail(result.errors)
  for (const text of result.notes) note(text)
  console.log(`Wrote ${result.written}`)
}

function runJobPlan(job: string) {
  const result = readJobPlan(root, job, paths)
  if ('errors' in result) return fail(result.errors)
  for (const text of result.notes) note(text)
  console.log(JSON.stringify(result.plan, null, 2))
}

function runCheckInfra(raw: string | undefined, extraArgs: number) {
  if (raw === undefined || extraArgs > 0 || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
    console.error('usage: factory.cjs check-infra <exit code>')
    process.exitCode = 1
    return
  }
  let output = ''
  try {
    output = readFileSync(0, 'utf8')
  } catch {
    output = ''
  }
  console.log(JSON.stringify({ kind: classifyInfra(Number(raw), output) }))
}

function runNext(job: string) {
  const planned = readJobPlan(root, job, paths)
  if ('errors' in planned) return fail(planned.errors)
  let facts: unknown
  try {
    facts = JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    return fail(['facts on stdin are not valid JSON'])
  }
  const result = nextStep(planned.plan, facts)
  if ('error' in result) return fail([result.error])
  console.log(JSON.stringify(result))
}

function runMigrate() {
  const result = migrate(root, paths)
  if ('errors' in result) {
    for (const error of result.errors) console.error(error)
    process.exitCode = 1
    return
  }
  for (const text of result.notes) note(text)
  for (const file of result.written) console.log(`Wrote ${file}`)
  console.log(`${paths.settings} is now ignored: review the new files, then you can delete it.`)
}

// Reads factory/scenarios/*.md from the repo root and the changed repo-relative paths from stdin. Read-only: writes
// no file and runs no shell.
function runScenarios() {
  const files: { slug: string; text: string }[] = []
  const dir = absPath(root, paths.scenarios)
  try {
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.md')) continue
      const file = join(dir, name)
      // Skip symlinks and other non-regular files: a scenario comes from the repo itself.
      if (!lstatSync(file).isFile()) continue
      files.push({ slug: name.slice(0, -'.md'.length), text: readFileSync(file, 'utf8') })
    }
  } catch {
    // No factory/scenarios folder: an empty selection, as for a repo without scenarios.
  }
  let input = ''
  try {
    input = readFileSync(0, 'utf8')
  } catch {
    input = ''
  }
  const changed = input
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '')
  const result = selectScenarios(files, changed, paths.scenarios)
  console.log(
    JSON.stringify({
      selected: result.selected.map((s) => ({ slug: s.slug, title: s.title, when: s.when, path: s.path })),
      problems: result.problems,
    }),
  )
  if (result.problems.length > 0) process.exitCode = 1
}


// Reads `<scorers>/<folder>/scorer.md` for every folder, skipping hidden entries and never following symlinks. A
// missing scorer folder is no scoring at all, not a problem.
function readScorerSources(): { sources: ScorerSource[]; topProblems: ScorerProblem[] } {
  const sources: ScorerSource[] = []
  const topProblems: ScorerProblem[] = []
  const dir = absPath(root, paths.scorers)
  let info
  try {
    info = lstatSync(dir)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { sources, topProblems }
    return {
      sources,
      topProblems: [{ file: paths.scorers, line: 1, path: '', message: `${SCORER_UNREADABLE} (${errorCode(error)})` }],
    }
  }
  if (info.isSymbolicLink()) {
    return { sources, topProblems: [{ file: paths.scorers, line: 1, path: '', message: SCORER_LINK }] }
  }
  if (!info.isDirectory()) {
    return { sources, topProblems: [{ file: paths.scorers, line: 1, path: '', message: 'is not a folder' }] }
  }
  let names: string[]
  try {
    names = readdirSync(dir).sort()
  } catch (error) {
    return {
      sources,
      topProblems: [{ file: paths.scorers, line: 1, path: '', message: `${SCORER_UNREADABLE} (${errorCode(error)})` }],
    }
  }
  for (const name of names) {
    if (name.startsWith('.')) continue
    const folder = join(dir, name)
    let folderInfo
    try {
      folderInfo = lstatSync(folder)
    } catch {
      continue
    }
    if (folderInfo.isSymbolicLink()) {
      sources.push({ name, text: undefined, problem: SCORER_LINK })
      continue
    }
    if (!folderInfo.isDirectory()) continue
    const file = join(folder, 'scorer.md')
    let fileInfo
    try {
      fileInfo = lstatSync(file)
    } catch (error) {
      if (errorCode(error) === 'ENOENT') sources.push({ name, text: undefined })
      else sources.push({ name, text: undefined, problem: `${SCORER_UNREADABLE} (${errorCode(error)})` })
      continue
    }
    if (fileInfo.isSymbolicLink()) {
      sources.push({ name, text: undefined, problem: SCORER_LINK })
      continue
    }
    if (!fileInfo.isFile()) {
      sources.push({ name, text: undefined, problem: 'is not a plain file' })
      continue
    }
    try {
      sources.push({ name, text: readFileSync(file, 'utf8') })
    } catch (error) {
      sources.push({ name, text: undefined, problem: `${SCORER_UNREADABLE} (${errorCode(error)})` })
    }
  }
  return { sources, topProblems }
}

function allScorers(): { scorers: Scorer[]; problems: ScorerProblem[] } {
  const { sources, topProblems } = readScorerSources()
  const result = validateScorers(sources, paths.scorers)
  const problems = [...topProblems, ...result.problems].sort(compareScorerProblems)
  return { scorers: result.scorers, problems }
}

function compareScorerProblems(a: ScorerProblem, b: ScorerProblem): number {
  return (
    (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    a.line - b.line ||
    (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
    (a.message < b.message ? -1 : a.message > b.message ? 1 : 0)
  )
}

// Read-only: validates every scorer and prints the valid ones without their rubric body. Writes nothing.
function runScorers() {
  const { scorers, problems } = allScorers()
  console.log(
    JSON.stringify({
      scorers: scorers.map((s) => ({
        name: s.name,
        targets: s.targets,
        samplingRate: s.samplingRate,
        passingScore: s.passingScore,
        labels: s.labels,
        ...(s.model !== undefined ? { model: s.model } : {}),
        path: s.path,
        version: s.version,
      })),
      problems,
    }),
  )
  if (problems.length > 0) process.exitCode = 1
}

// The regular files of the job folder that a scorer target covers, in repo-relative paths.
function jobArtifacts(id: string, jobDir: string): Partial<Record<ScorerTarget, string[]>> {
  const base = `${paths.jobs}/${id}`
  const artifact: Partial<Record<ScorerTarget, string[]>> = {}
  const isRegular = (rel: string): boolean => {
    try {
      return lstatSync(join(jobDir, rel)).isFile()
    } catch {
      return false
    }
  }
  if (isRegular('spec.md')) artifact.spec = [`${base}/spec.md`]
  if (isRegular('build.md')) artifact.build = [`${base}/build.md`]
  const rounds: { n: number; name: string }[] = []
  let names: string[] = []
  try {
    names = readdirSync(jobDir).sort()
  } catch {
    names = []
  }
  for (const name of names) {
    const m = /^round-(\d+)$/.exec(name)
    if (!m) continue
    const roundDir = join(jobDir, name)
    try {
      if (!lstatSync(roundDir).isDirectory()) continue
    } catch {
      continue
    }
    rounds.push({ n: Number(m[1]), name })
  }
  rounds.sort((a, b) => a.n - b.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const reviews: string[] = []
  const verify: string[] = []
  for (const { name } of rounds) {
    const roundDir = join(jobDir, name)
    let files: string[] = []
    try {
      files = readdirSync(roundDir).sort()
    } catch {
      files = []
    }
    for (const file of files) {
      const rel = `${base}/${name}/${file}`
      if (/^review-.+\.md$/.test(file) && isRegular(`${name}/${file}`)) reviews.push(rel)
      if (file === 'verify.md' && isRegular(`${name}/${file}`)) verify.push(rel)
    }
  }
  if (reviews.length > 0) artifact.reviews = reviews
  if (verify.length > 0) artifact.verify = verify
  if (isRegular('job.json')) artifact.task = [`${base}/job.json`]
  return artifact
}

// Read-only: the due scorers of a job with their target artifacts and output paths. Writes nothing and runs no shell.
function runScorePlan(id: string) {
  const jobDir = retroJobDir(id)
  if (jobDir === undefined) return
  const jobText = readRegularFile(join(jobDir, 'job.json'))
  let stage: string | undefined
  if (jobText !== undefined) {
    try {
      const job = parseJobFile(jobText, id)
      stage = job?.stage
    } catch {
      stage = undefined
    }
  }
  const finished = isFinishedStage(stage)
  const { scorers, problems } = allScorers()
  const artifacts = jobArtifacts(id, jobDir)
  const present = new Set<ScorerTarget>(Object.keys(artifacts) as ScorerTarget[])
  const due = finished ? selectDueScorers(scorers, id, true, present) : []
  console.log(
    JSON.stringify({
      finished,
      scorers: due.map(({ scorer, targets }) => ({
        name: scorer.name,
        version: scorer.version,
        path: scorer.path,
        output: `${paths.jobs}/${id}/scores/${scorer.name}.json`,
        targets,
        artifacts: Object.fromEntries(targets.map((t) => [t, artifacts[t] ?? []])),
        labels: scorer.labels,
        passingScore: scorer.passingScore,
        ...(scorer.model !== undefined ? { model: scorer.model } : {}),
      })),
      problems,
    }),
  )
}

// A valid scorer of the configured scorers folder, or why the command must stop with exit 1. Refuses symlinks.
function loadScorerForCommand(name: string): Scorer | undefined {
  if (!isScorerName(name)) {
    console.error(`Bad scorer name: ${name}`)
    process.exitCode = 1
    return undefined
  }
  const dir = absPath(root, paths.scorers)
  let dirInfo
  try {
    dirInfo = lstatSync(dir)
  } catch (error) {
    console.error(`${paths.scorers}: ${SCORER_UNREADABLE} (${errorCode(error)})`)
    process.exitCode = 1
    return undefined
  }
  if (dirInfo.isSymbolicLink()) {
    console.error(`${paths.scorers}: ${SCORER_LINK}`)
    process.exitCode = 1
    return undefined
  }
  if (!dirInfo.isDirectory()) {
    console.error(`${paths.scorers}: is not a folder`)
    process.exitCode = 1
    return undefined
  }
  const folder = join(dir, name)
  const relFolder = `${paths.scorers}/${name}`
  let folderInfo
  try {
    folderInfo = lstatSync(folder)
  } catch (error) {
    console.error(`${relFolder}: ${SCORER_UNREADABLE} (${errorCode(error)})`)
    process.exitCode = 1
    return undefined
  }
  if (folderInfo.isSymbolicLink()) {
    console.error(`${relFolder}: ${SCORER_LINK}`)
    process.exitCode = 1
    return undefined
  }
  if (!folderInfo.isDirectory()) {
    console.error(`${relFolder}: is not a folder`)
    process.exitCode = 1
    return undefined
  }
  const file = join(folder, 'scorer.md')
  const rel = `${paths.scorers}/${name}/scorer.md`
  let fileInfo
  try {
    fileInfo = lstatSync(file)
  } catch (error) {
    console.error(`${rel}: ${SCORER_UNREADABLE} (${errorCode(error)})`)
    process.exitCode = 1
    return undefined
  }
  if (fileInfo.isSymbolicLink()) {
    console.error(`${rel}: ${SCORER_LINK}`)
    process.exitCode = 1
    return undefined
  }
  if (!fileInfo.isFile()) {
    console.error(`${rel}: is not a plain file`)
    process.exitCode = 1
    return undefined
  }
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    console.error(`${rel}: ${SCORER_UNREADABLE} (${errorCode(error)})`)
    process.exitCode = 1
    return undefined
  }
  const parsed = parseScorer(name, text, paths.scorers)
  if (parsed.problems.length > 0 || !parsed.scorer) {
    for (const problem of parsed.problems) console.error(formatProblem(problem))
    if (parsed.problems.length === 0) console.error(`${rel}: is not a valid scorer`)
    process.exitCode = 1
    return undefined
  }
  return parsed.scorer
}

// The scores folder of a job as a real directory inside the job folder, or undefined when missing (missingOk) or
// refused with exit 1. Creates it only when create is true.
function scoresDirFor(jobDir: string, id: string, create: boolean): string | undefined {
  const scoresDir = join(jobDir, 'scores')
  const rel = `${paths.jobs}/${id}/scores`
  let info
  try {
    info = lstatSync(scoresDir)
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      console.error(`${rel}: ${SCORER_UNREADABLE} (${errorCode(error)})`)
      process.exitCode = 1
      return undefined
    }
    if (!create) return undefined
    try {
      mkdirSync(scoresDir)
      info = lstatSync(scoresDir)
    } catch (makeError) {
      console.error(`${rel}: could not be created (${errorCode(makeError)})`)
      process.exitCode = 1
      return undefined
    }
  }
  if (info.isSymbolicLink()) {
    console.error(`${rel}: ${SCORER_LINK}`)
    process.exitCode = 1
    return undefined
  }
  if (!info.isDirectory()) {
    console.error(`${rel}: is not a folder`)
    process.exitCode = 1
    return undefined
  }
  return scoresDir
}

// Writes a regular file without following a symlink at the final path.
function writeRegularNoFollow(file: string, text: string): void {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0), 0o644)
  try {
    writeFileSync(fd, text)
  } finally {
    closeSync(fd)
  }
}

// Validates the scorer's result file and rewrites it as the canonical success JSON with the scorer version.
function runRecordScore(id: string, name: string) {
  const jobDir = retroJobDir(id)
  if (jobDir === undefined) return
  const scorer = loadScorerForCommand(name)
  if (scorer === undefined) return
  const scoresDir = scoresDirFor(jobDir, id, false)
  if (process.exitCode === 1) return
  const resultPath = join(jobDir, 'scores', `${name}.json`)
  const rel = `${paths.jobs}/${id}/scores/${name}.json`
  let text: string | undefined
  if (scoresDir !== undefined) {
    let info
    try {
      info = lstatSync(resultPath)
    } catch {
      info = undefined
    }
    if (info !== undefined) {
      if (info.isSymbolicLink()) {
        console.error(`${rel}: ${SCORER_LINK}`)
        process.exitCode = 1
        return
      }
      if (!info.isFile()) {
        console.error(`${rel}: is not a plain file`)
        process.exitCode = 1
        return
      }
      try {
        text = readFileSync(resultPath, 'utf8')
      } catch (error) {
        console.error(`${rel}: ${SCORER_UNREADABLE} (${errorCode(error)})`)
        process.exitCode = 1
        return
      }
    }
  }
  const parsed = parseScoreResult(text, scorer)
  if (!parsed.result) {
    console.log(JSON.stringify({ ok: false, problems: parsed.problems }))
    return
  }
  const canonical =
    JSON.stringify({
      label: parsed.result.label,
      score: parsed.result.score,
      rationale: parsed.result.rationale,
      version: scorer.version,
    }) + '\n'
  try {
    writeRegularNoFollow(resultPath, canonical)
  } catch (error) {
    console.error(`${rel}: could not be written (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  console.log(JSON.stringify({ ok: true, label: parsed.result.label, score: parsed.result.score, version: scorer.version }))
}

// Records an error result for a malformed or missing result file; the message never holds the result file's text.
function runScoreError(id: string, name: string) {
  const jobDir = retroJobDir(id)
  if (jobDir === undefined) return
  const scorer = loadScorerForCommand(name)
  if (scorer === undefined) return
  const scoresDir = scoresDirFor(jobDir, id, true)
  if (scoresDir === undefined) return
  const resultPath = join(jobDir, 'scores', `${name}.json`)
  const rel = `${paths.jobs}/${id}/scores/${name}.json`
  let info
  try {
    info = lstatSync(resultPath)
  } catch {
    info = undefined
  }
  let message = 'result file is missing'
  if (info !== undefined) {
    if (info.isSymbolicLink()) {
      console.error(`${rel}: ${SCORER_LINK}`)
      process.exitCode = 1
      return
    }
    if (!info.isFile()) {
      console.error(`${rel}: is not a plain file`)
      process.exitCode = 1
      return
    }
    let text: string | undefined
    try {
      text = readFileSync(resultPath, 'utf8')
    } catch {
      text = undefined
    }
    const parsed = parseScoreResult(text, scorer)
    if (parsed.problems.length > 0) message = parsed.problems[0]!
  }
  const canonical = JSON.stringify({ error: message, version: scorer.version }) + '\n'
  try {
    writeRegularNoFollow(resultPath, canonical)
  } catch (error) {
    console.error(`${rel}: could not be written (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  console.log(JSON.stringify({ ok: true, error: message, version: scorer.version }))
}

function errorCode(error: unknown): string {
  return (error as { code?: string }).code ?? 'unknown error'
}

function reviewVerdict(text: string): string {
  const first = (text.replace(/^\uFEFF/, '').split(/\r?\n/)[0] ?? '').trim()
  return first.replace(/^VERDICT:\s*/i, '').trim()
}

// Reads only the job's counted review files and dismissed.json. Read-only: prints one JSON object and writes nothing.
function runFindings(id: string) {
  if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') {
    console.error(`Bad job id: ${id}`)
    process.exitCode = 1
    return
  }
  const relativeJob = `${paths.jobs}/${id}`
  const jobDir = absPath(root, relativeJob)
  let info
  try {
    info = lstatSync(jobDir)
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  if (!info.isDirectory()) {
    console.error(`${relativeJob}: could not be read (not a directory)`)
    process.exitCode = 1
    return
  }
  let names: string[]
  try {
    names = readdirSync(jobDir).sort()
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  let dismissedText = ''
  try {
    const file = join(jobDir, DISMISSED_FILE)
    if (lstatSync(file).isFile()) dismissedText = readFileSync(file, 'utf8')
  } catch {
    dismissedText = ''
  }
  const dismissed = parseDismissed(dismissedText)

  const rounds: { n: number; reviews: { kind: string; verdict: string; text: string }[] }[] = []
  let newest = 0
  for (const name of names) {
    const match = /^round-(\d+)$/.exec(name)
    if (!match) continue
    const roundDir = join(jobDir, name)
    let roundInfo
    try {
      roundInfo = lstatSync(roundDir)
    } catch {
      continue
    }
    if (!roundInfo.isDirectory()) continue
    let files: string[]
    try {
      files = readdirSync(roundDir).sort()
    } catch {
      continue
    }
    const reviews: { kind: string; verdict: string; text: string }[] = []
    for (const file of files) {
      const review = /^review-(.+)\.md$/.exec(file)
      if (!review) continue
      const kind = review[1]!
      if (kind === 'human' || kind === 'tests') continue
      const path = join(roundDir, file)
      try {
        if (!lstatSync(path).isFile()) continue
        const text = readFileSync(path, 'utf8')
        reviews.push({ kind, verdict: reviewVerdict(text), text })
      } catch {
        // A file removed or unreadable between the listing and the read: skip just that one.
      }
    }
    if (reviews.length > 0) newest = Math.max(newest, Number(match[1]))
    rounds.push({ n: Number(match[1]), reviews })
  }

  const tracked = trackFindings(rounds, dismissed)
  const gate = findingsGate(rounds, dismissed)
  const open = gate.open.map((o) => ({
    id: o.id,
    kind: o.kind,
    round: o.round,
    severity: o.severity,
    file: o.file,
    ...(o.line !== undefined ? { line: o.line } : {}),
    claim: o.claim,
    state: o.state,
  }))
  console.log(JSON.stringify({ round: newest, verdicts: gate.verdicts, problems: tracked.problems, open }))
}

// Reads the job folder and repo settings and the branch numstat on stdin, then prints one {level, reasons} JSON
// object. Read-only: writes nothing, runs no shell or git itself and never throws on missing/unreadable files.
function runRisk(id: string) {
  if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') {
    console.error(`Bad job id: ${id}`)
    process.exitCode = 1
    return
  }
  const relativeJob = `${paths.jobs}/${id}`
  const jobDir = absPath(root, relativeJob)
  let info
  try {
    info = lstatSync(jobDir)
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  if (!info.isDirectory()) {
    console.error(`${relativeJob}: could not be read (not a directory)`)
    process.exitCode = 1
    return
  }
  let names: string[]
  try {
    names = readdirSync(jobDir).sort()
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  const readRegular = (file: string): string | undefined => {
    try {
      if (!lstatSync(file).isFile()) return undefined
      return readFileSync(file, 'utf8')
    } catch {
      return undefined
    }
  }
  const jobText = readRegular(join(jobDir, 'job.json'))
  let job
  if (jobText !== undefined) {
    try {
      job = parseJobFile(jobText, id)
    } catch {
      job = undefined
    }
  }
  const spec = readRegular(join(jobDir, 'spec.md'))
  const dismissed = parseDismissed(readRegular(join(jobDir, DISMISSED_FILE)) ?? '')
  const rounds: RiskRoundSnapshot[] = []
  const findingRounds: { n: number; reviews: { kind: string; verdict: string; text: string }[] }[] = []
  for (const name of names) {
    const match = /^round-(\d+)$/.exec(name)
    if (!match) continue
    const roundDir = join(jobDir, name)
    let roundInfo
    try {
      roundInfo = lstatSync(roundDir)
    } catch {
      continue
    }
    if (!roundInfo.isDirectory()) continue
    let files: string[]
    try {
      files = readdirSync(roundDir).sort()
    } catch {
      continue
    }
    const reviews: { kind: string; verdict: string; text: string }[] = []
    for (const file of files) {
      const review = /^review-(.+)\.md$/.exec(file)
      if (!review) continue
      const kind = review[1]!
      if (kind === 'human' || kind === 'tests') continue
      const path = join(roundDir, file)
      try {
        if (!lstatSync(path).isFile()) continue
        const text = readFileSync(path, 'utf8')
        reviews.push({ kind, verdict: reviewVerdict(text), text })
      } catch {
        // A file removed or unreadable between the listing and the read: skip just that one.
      }
    }
    const verify = readRegular(join(roundDir, 'verify.md'))
    const scenarios = readRegular(join(roundDir, 'scenarios.md'))
    const n = Number(match[1])
    rounds.push({
      n,
      ...(verify !== undefined ? { verify } : {}),
      ...(scenarios !== undefined ? { scenarios } : {}),
    })
    findingRounds.push({ n, reviews })
  }
  const tracked = trackFindings(findingRounds, dismissed)
  let stdin = ''
  try {
    stdin = readFileSync(0, 'utf8')
  } catch {
    stdin = ''
  }
  let alwaysEscalate: string[] | undefined
  try {
    alwaysEscalate = alwaysEscalateAt(root, paths)
  } catch {
    alwaysEscalate = undefined
  }
  const result = riskFromSnapshot({
    job,
    rounds,
    ...(spec !== undefined ? { spec } : {}),
    findings: findingRounds.length > 0 ? tracked.findings : undefined,
    changedFiles: parseNumstatInput(stdin),
    alwaysEscalate,
    layout: paths,
  })
  console.log(JSON.stringify(result))
}

// The job folder for the retro commands, or why the id or folder cannot be used (on stderr, exit 1).
function retroJobDir(id: string): string | undefined {
  if (!isSafeRetroJobId(id)) {
    console.error(`Bad job id: ${id}`)
    process.exitCode = 1
    return undefined
  }
  const relativeJob = `${paths.jobs}/${id}`
  const jobDir = absPath(root, relativeJob)
  let info
  try {
    info = lstatSync(jobDir)
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return undefined
  }
  if (!info.isDirectory()) {
    console.error(`${relativeJob}: could not be read (not a directory)`)
    process.exitCode = 1
    return undefined
  }
  return jobDir
}

function readRegularFile(file: string): string | undefined {
  try {
    return lstatSync(file).isFile() ? readFileSync(file, 'utf8') : undefined
  } catch {
    return undefined
  }
}

// Read-only: reads job.json and prints {due} from retroDue. Writes nothing and runs no shell.
function runRetroDue(id: string, stage: string) {
  const jobDir = retroJobDir(id)
  if (jobDir === undefined) return
  const text = readRegularFile(join(jobDir, 'job.json'))
  let job
  if (text !== undefined) {
    try {
      job = parseJobFile(text, id)
    } catch {
      job = undefined
    }
  }
  console.log(JSON.stringify({ due: retroDue(job?.retro, stage) }))
}

// Merges a valid retro.md into the configured learnings file. Writes only that file, and runs no git or shell.
function runLearn(id: string) {
  const jobDir = retroJobDir(id)
  if (jobDir === undefined) return
  const parsed = parseRetro(readRegularFile(join(jobDir, 'retro.md')))
  const okay = parsed.stage !== undefined && parsed.outcome !== ''
  const result = (ok: boolean, added: number, total: number, problems: string[]) =>
    console.log(
      JSON.stringify({
        ok,
        stage: parsed.stage ?? null,
        category: parsed.category,
        lessons: parsed.lessons.length,
        added,
        total,
        problems,
      }),
    )
  if (!okay) return result(false, 0, 0, parsed.problems)

  const learningsPath = absPath(root, paths.learnings)
  let existing: string | undefined
  try {
    const info = lstatSync(learningsPath)
    if (!info.isFile()) return result(false, 0, 0, [...parsed.problems, 'the learnings path is not a regular file'])
    existing = readFileSync(learningsPath, 'utf8')
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      return result(false, 0, 0, [...parsed.problems, 'the learnings file could not be read'])
    }
  }
  const merged = mergeLearnings(existing, id, parsed.category, parsed.lessons)
  try {
    writeFileSync(learningsPath, merged.text)
  } catch {
    return result(false, 0, 0, [...parsed.problems, 'the learnings file could not be written'])
  }
  result(true, merged.added, merged.total, parsed.problems)
}

// The body of the first heading matching title, telling apart a missing section from an empty one.
function headingSection(markdown: string, title: RegExp): { found: boolean; body: string } {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && title.test(l.replace(/^#+\s*/, '').trim()))
  if (start < 0) return { found: false, body: '' }
  const level = /^#+/.exec(lines[start])![0].length
  let end = start + 1
  while (end < lines.length) {
    const h = /^(#+)\s/.exec(lines[end])
    if (h && h[1].length <= level) break
    end++
  }
  return { found: true, body: lines.slice(start + 1, end).join('\n') }
}

// Reads the newest round that has a review-ui.md or shots/, its report.json, spec.md and the review's UI checks
// status, and prints the parsed evidence and gate as one JSON object. Read-only: writes nothing, runs no shell.
function runUiReport(id: string) {
  if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') {
    console.error(`Bad job id: ${id}`)
    process.exitCode = 1
    return
  }
  const relativeJob = `${paths.jobs}/${id}`
  const jobDir = absPath(root, relativeJob)
  let info
  try {
    info = lstatSync(jobDir)
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  if (!info.isDirectory()) {
    console.error(`${relativeJob}: could not be read (not a directory)`)
    process.exitCode = 1
    return
  }
  const readRegular = (file: string): string | undefined => {
    try {
      return lstatSync(file).isFile() ? readFileSync(file, 'utf8') : undefined
    } catch {
      return undefined
    }
  }
  let names: string[]
  try {
    names = readdirSync(jobDir).sort()
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  let newest = 0
  let chosen: string | undefined
  for (const name of names) {
    const match = /^round-(\d+)$/.exec(name)
    if (!match) continue
    const roundDir = join(jobDir, name)
    let roundInfo
    try {
      roundInfo = lstatSync(roundDir)
    } catch {
      continue
    }
    if (!roundInfo.isDirectory()) continue
    let hasReview = false
    let hasShots = false
    try {
      hasReview = lstatSync(join(roundDir, 'review-ui.md')).isFile()
    } catch {
      hasReview = false
    }
    try {
      hasShots = lstatSync(join(roundDir, 'shots')).isDirectory()
    } catch {
      hasShots = false
    }
    if (!hasReview && !hasShots) continue
    const n = Number(match[1])
    if (n > newest) {
      newest = n
      chosen = name
    }
  }
  if (!chosen) {
    console.log(JSON.stringify({ round: 0, outcome: 'skip', problems: [], changes: [], screens: [] }))
    return
  }
  const roundDir = join(jobDir, chosen)
  const shotsDir = join(roundDir, 'shots')
  let files: string[] = []
  try {
    if (lstatSync(shotsDir).isDirectory()) {
      files = readdirSync(shotsDir)
        .filter((name) => isShotFile(name) && lstatSync(join(shotsDir, name)).isFile())
        .sort()
    }
  } catch {
    files = []
  }
  const shotSlugs = pairShots(files).map((s) => s.name)
  const reportText = readRegular(join(shotsDir, 'report.json'))
  const reviewText = readRegular(join(roundDir, 'review-ui.md')) ?? ''
  const specText = readRegular(join(jobDir, 'spec.md'))
  const parsed = parseUiReport(reportText, shotSlugs, specText)
  const uiSection = headingSection(reviewText, /^ui checks$/i)
  const status = uiSection.found ? uiChecksStatus(uiSection.body) : undefined
  const reportMissing = reportText === undefined || reportText.trim() === ''
  let outcome: string
  let notTaken: string | undefined
  let changes: string[] = []
  if (shotSlugs.length === 0) outcome = 'skip'
  else if (!uiSection.found && reportMissing) outcome = 'skip'
  else if (parsed.notTaken !== undefined) {
    outcome = 'not_taken'
    // A review's `not taken: <reason>` wins when the report is missing; otherwise the parser reason is used.
    notTaken = reportMissing && status?.status === 'not taken' ? status.reason : parsed.notTaken
  } else if (status?.status === 'not taken') {
    outcome = 'not_taken'
    notTaken = status.reason
  } else {
    outcome = parsed.gate.outcome
    changes = parsed.gate.changes
  }
  console.log(
    JSON.stringify({
      round: Number(chosen.slice('round-'.length)),
      outcome,
      ...(notTaken !== undefined ? { notTaken } : {}),
      problems: parsed.problems,
      changes,
      screens: parsed.screens.map((s) => ({
        slug: s.slug,
        consoleErrors: s.consoleErrors,
        seriousA11y: s.seriousA11y,
        newConsoleErrors: s.newConsoleErrors,
        newSeriousA11y: s.newSeriousA11y,
        ...(s.diffPercent !== undefined ? { diffPercent: s.diffPercent } : {}),
      })),
    }),
  )
}

interface UiCheckScreen {
  slug: string
  path: string
}

interface UiCheckInput {
  side: 'before' | 'after'
  port: number
  screens: UiCheckScreen[]
}

function oneLine(value: unknown): string {
  return String((value as { message?: unknown })?.message ?? value)
    .replace(/\s+/g, ' ')
    .trim()
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseUiCheckInput(raw: string): UiCheckInput {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new Error('stdin is not valid JSON')
  }
  if (!isPlainObject(value)) throw new Error('stdin must be a JSON object')
  for (const key of Object.keys(value)) {
    if (!['side', 'port', 'screens'].includes(key)) throw new Error('stdin has an unknown key')
  }
  if (value.side !== 'before' && value.side !== 'after') throw new Error('side must be "before" or "after"')
  if (typeof value.port !== 'number' || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535) {
    throw new Error('port must be an integer from 1 to 65535')
  }
  if (!Array.isArray(value.screens) || value.screens.length > 200) {
    throw new Error('screens must be an array of at most 200 screens')
  }
  const seen = new Set<string>()
  const screens: UiCheckScreen[] = []
  for (const entry of value.screens as unknown[]) {
    if (!isPlainObject(entry)) throw new Error('each screen must be an object')
    for (const key of Object.keys(entry)) {
      if (key !== 'slug' && key !== 'path') throw new Error('a screen has an unknown key')
    }
    if (!isUiSlug(entry.slug)) throw new Error('a screen slug is invalid')
    if (seen.has(entry.slug)) throw new Error('a screen slug is duplicated')
    seen.add(entry.slug)
    if (
      typeof entry.path !== 'string' ||
      entry.path.length < 1 ||
      entry.path.length > 1000 ||
      !entry.path.startsWith('/') ||
      /[\u0000-\u001f\u007f\\]/.test(entry.path)
    ) {
      throw new Error('a screen path must start with / and contain no control characters')
    }
    screens.push({ slug: entry.slug, path: entry.path })
  }
  return { side: value.side, port: value.port, screens }
}

// A minimal PNG decoder for the screenshots the reviewer saves: 8-bit non-interlaced PNG (gray, RGB, palette, gray
// with alpha or RGBA). Node's zlib is already available, so the factory needs no image package.
interface DecodedPng {
  width: number
  height: number
  rgba: Uint8Array
}

function decodePng(data: Buffer): DecodedPng {
  const SIG = [137, 80, 78, 71, 13, 10, 26, 10]
  if (data.length < 8 || SIG.some((b, i) => data[i] !== b)) throw new Error('not a PNG file')
  let off = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  let palette: Buffer | undefined
  let trns: Buffer | undefined
  const idat: Buffer[] = []
  while (off + 8 <= data.length) {
    const len = data.readUInt32BE(off)
    const type = data.toString('ascii', off + 4, off + 8)
    if (off + 12 + len > data.length) throw new Error('truncated PNG')
    const chunk = data.subarray(off + 8, off + 8 + len)
    if (type === 'IHDR') {
      if (len < 13) throw new Error('bad IHDR')
      width = chunk.readUInt32BE(0)
      height = chunk.readUInt32BE(4)
      bitDepth = chunk[8]!
      colorType = chunk[9]!
      interlace = chunk[12]!
    } else if (type === 'PLTE') palette = Buffer.from(chunk)
    else if (type === 'tRNS') trns = Buffer.from(chunk)
    else if (type === 'IDAT') idat.push(Buffer.from(chunk))
    else if (type === 'IEND') break
    off += 12 + len
  }
  if (!width || !height) throw new Error('missing image size')
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth}`)
  if (interlace !== 0) throw new Error('interlaced PNG is not supported')
  const channels =
    colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0
  if (!channels) throw new Error('unsupported PNG color type')
  if (colorType === 3 && !palette) throw new Error('missing PNG palette')
  if (idat.length === 0) throw new Error('no image data')
  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(idat))
  } catch {
    throw new Error('image data could not be decoded')
  }
  const stride = width * channels
  if (raw.length < height * (stride + 1)) throw new Error('truncated image data')
  const px = Buffer.alloc(height * stride)
  let pos = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++]!
    const row = y * stride
    for (let x = 0; x < stride; x++) {
      const value = raw[pos++]!
      const a = x >= channels ? px[row + x - channels]! : 0
      const b = y > 0 ? px[row - stride + x]! : 0
      const c = x >= channels && y > 0 ? px[row - stride + x - channels]! : 0
      let out: number
      if (filter === 0) out = value
      else if (filter === 1) out = value + a
      else if (filter === 2) out = value + b
      else if (filter === 3) out = value + ((a + b) >> 1)
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        out = value + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
      } else throw new Error('bad PNG filter')
      px[row + x] = out & 255
    }
  }
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const o = i * 4
    if (colorType === 6) {
      rgba[o] = px[i * 4]!
      rgba[o + 1] = px[i * 4 + 1]!
      rgba[o + 2] = px[i * 4 + 2]!
      rgba[o + 3] = px[i * 4 + 3]!
    } else if (colorType === 2) {
      rgba[o] = px[i * 3]!
      rgba[o + 1] = px[i * 3 + 1]!
      rgba[o + 2] = px[i * 3 + 2]!
      rgba[o + 3] = 255
    } else if (colorType === 0) {
      rgba[o] = px[i]!
      rgba[o + 1] = px[i]!
      rgba[o + 2] = px[i]!
      rgba[o + 3] = 255
    } else if (colorType === 4) {
      rgba[o] = px[i * 2]!
      rgba[o + 1] = px[i * 2]!
      rgba[o + 2] = px[i * 2]!
      rgba[o + 3] = px[i * 2 + 1]!
    } else {
      const idx = px[i]!
      rgba[o] = palette![idx * 3] ?? 0
      rgba[o + 1] = palette![idx * 3 + 1] ?? 0
      rgba[o + 2] = palette![idx * 3 + 2] ?? 0
      rgba[o + 3] = trns && idx < trns.length ? trns[idx]! : 255
    }
  }
  return { width, height, rgba }
}

function comparePng(a: DecodedPng, b: DecodedPng): number {
  if (a.width !== b.width || a.height !== b.height) throw new Error('images have different dimensions')
  const total = a.width * a.height
  if (total === 0) throw new Error('empty image')
  let changed = 0
  for (let i = 0; i < total; i++) {
    const o = i * 4
    if (
      a.rgba[o] !== b.rgba[o] ||
      a.rgba[o + 1] !== b.rgba[o + 1] ||
      a.rgba[o + 2] !== b.rgba[o + 2] ||
      a.rgba[o + 3] !== b.rgba[o + 3]
    )
      changed++
  }
  return Math.round((changed / total) * 1000) / 10
}

// The browser checks the ui-reviewer runs while each preview is up. Reads one JSON object on stdin, scans each screen
// on that side with the project's own Playwright and axe-core, and on the after side writes shots/report.json.
// Installs nothing and opens only http://localhost:<port>.
async function runUiChecks(argv: string[]) {
  const [id, roundArg, rootArg = '.', ...rest] = argv
  if (!id || !roundArg || rest.length > 0) return usage()
  if (!/^[\w.-]+$/.test(id) || id === '.' || id === '..') {
    console.error(`Bad job id: ${id}`)
    process.exitCode = 1
    return
  }
  if (!/^\d+$/.test(roundArg) || Number(roundArg) < 1) {
    console.error(`Bad round: ${roundArg}`)
    process.exitCode = 1
    return
  }
  const round = Number(roundArg)
  const checkLayout = layoutAt(rootArg, process.env)
  if (checkLayout.problems.length > 0) {
    for (const problem of checkLayout.problems) console.error(problem)
    process.exitCode = 1
    return
  }
  const repoRoot = resolve(rootArg)
  const relativeJob = `${checkLayout.paths.jobs}/${id}`
  const jobDir = absPath(repoRoot, relativeJob)
  let jobInfo
  try {
    jobInfo = lstatSync(jobDir)
  } catch (error) {
    console.error(`${relativeJob}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  if (!jobInfo.isDirectory()) {
    console.error(`${relativeJob}: could not be read (not a directory)`)
    process.exitCode = 1
    return
  }
  const fail = (reason: string) => {
    console.error(`ui-checks: ${reason}`)
    process.exitCode = 1
  }
  let input: UiCheckInput
  try {
    let raw = ''
    try {
      raw = readFileSync(0, 'utf8')
    } catch {
      raw = ''
    }
    input = parseUiCheckInput(raw)
  } catch (error) {
    return fail(oneLine(error))
  }
  const shotsDir = join(jobDir, `round-${round}`, 'shots')
  // Keyed by the job folder, so two projects with the same job id and round never share a partial scan.
  const stateKey = createHash('sha256').update(jobDir).digest('hex').slice(0, 16)
  const statePath = join(tmpdir(), `factory-ui-checks-${stateKey}-${round}.json`)
  const requireFromRoot = createRequire(join(repoRoot, 'package.json'))
  const optionalRequire = (name: string): { value?: unknown } => {
    try {
      return { value: requireFromRoot(name) }
    } catch {
      return {}
    }
  }
  const playwright = (optionalRequire('playwright').value ?? optionalRequire('playwright-core').value) as
    | { chromium?: { launch: (options?: Record<string, unknown>) => Promise<unknown> } }
    | undefined
  const chromium = playwright?.chromium
  const axe = optionalRequire('axe-core').value as { source?: unknown } | undefined
  let browser: { newPage: (options?: Record<string, unknown>) => Promise<PageLike>; close: () => Promise<void> } | undefined
  try {
    if (!chromium || typeof chromium.launch !== 'function') {
      throw new Error('playwright is not installed in the project (install playwright or playwright-core)')
    }
    if (!axe || typeof axe.source !== 'string') throw new Error('axe-core is not installed in the project')
    try {
      browser = (await chromium.launch()) as typeof browser
    } catch (first) {
      let last: unknown = first
      for (const channel of ['chrome', 'msedge', 'chromium']) {
        try {
          browser = (await chromium.launch({ channel })) as typeof browser
          break
        } catch (error) {
          last = error
        }
      }
      if (!browser) throw new Error(`browser could not start: ${oneLine(last)}`)
    }
    const scans: { slug: string; path: string; scan: UiScan }[] = []
    for (const screen of input.screens) {
      let page: PageLike | undefined
      try {
        page = await browser!.newPage({ viewport: { width: 1280, height: 800 } })
        const errors = new Set<string>()
        page.on('console', (event: unknown) => {
          try {
            const msg = event as ConsoleMsgLike
            if (msg.type() === 'error') {
              const text = String(msg.text()).trim()
              if (text) errors.add(text.slice(0, MAX_UI_TEXT))
            }
          } catch {
            // A console message without usable text is skipped, never a failure of the scan.
          }
        })
        page.on('pageerror', (error: unknown) => {
          const text = oneLine(error).slice(0, MAX_UI_TEXT)
          if (text) errors.add(text)
        })
        try {
          await page.goto(`http://localhost:${input.port}${screen.path}`, { waitUntil: 'load' })
        } catch (error) {
          throw new Error(`page ${screen.slug} could not load: ${oneLine(error)}`)
        }
        let results: unknown
        try {
          await page.evaluate(axe.source)
          results = await page.evaluate(async () => {
            const a = (globalThis as { axe?: { run: () => Promise<unknown> } }).axe
            if (!a) throw new Error('axe-core did not load')
            const res = (await a.run()) as {
              violations?: { id?: unknown; impact?: unknown; nodes?: { impact?: unknown; target?: unknown }[] }[]
            }
            return (res?.violations ?? []).map((v) => ({
              id: v.id,
              impact: v.impact ?? null,
              nodes: (v.nodes ?? []).map((n) => ({ impact: n.impact ?? null, target: n.target ?? null })),
            }))
          })
        } catch (error) {
          throw new Error(`axe-core failed on ${screen.slug}: ${oneLine(error)}`)
        }
        const a11y = new Map<string, A11yIssue>()
        for (const violation of Array.isArray(results) ? (results as Record<string, unknown>[]) : []) {
          const rule = String(violation.id ?? '').trim().slice(0, MAX_UI_A11Y_TEXT)
          const nodes = Array.isArray(violation.nodes) ? (violation.nodes as Record<string, unknown>[]) : []
          for (const node of nodes) {
            const impact = normalizeImpact(node.impact ?? violation.impact)
            const target = node.target
            const selector = (Array.isArray(target) ? target.map(String).join(' ') : String(target ?? ''))
              .trim()
              .slice(0, MAX_UI_A11Y_TEXT)
            if (!rule || !selector) continue
            const issue: A11yIssue = { rule, impact, selector }
            a11y.set(`${rule}\u0000${impact}\u0000${selector}`, issue)
          }
        }
        const scan: UiScan = {
          consoleErrors: [...errors].sort(),
          a11y: [...a11y.values()].sort(
            (a, b) =>
              (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0) ||
              (a.impact < b.impact ? -1 : a.impact > b.impact ? 1 : 0) ||
              (a.selector < b.selector ? -1 : a.selector > b.selector ? 1 : 0),
          ),
        }
        scans.push({ slug: screen.slug, path: screen.path, scan })
      } finally {
        if (page) await page.close().catch(() => {})
      }
    }
    if (input.side === 'before') {
      writeFileSync(statePath, `${JSON.stringify({ screens: scans.map((s) => ({ slug: s.slug, path: s.path, ...s.scan })) })}\n`)
      return
    }
    // After: union the temporary before scans (absent means no before screens) with this side's scans.
    interface UnionScreen {
      slug: string
      path: string
      before?: UiScan
      after?: UiScan
    }
    const union = new Map<string, UnionScreen>()
    if (existsRegular(statePath)) {
      let state: unknown
      try {
        state = JSON.parse(readFileSync(statePath, 'utf8'))
      } catch {
        throw new Error('temporary before state is not valid JSON')
      }
      const list = isPlainObject(state) && Array.isArray(state.screens) ? (state.screens as unknown[]) : null
      if (!list) throw new Error('temporary before state is malformed')
      for (const entry of list) {
        if (!isPlainObject(entry) || !isUiSlug(entry.slug)) throw new Error('temporary before state is malformed')
        const path = typeof entry.path === 'string' && entry.path.startsWith('/') ? entry.path : '/'
        const scan = toScan(entry)
        if (scan) union.set(entry.slug, { slug: entry.slug, path, before: scan })
      }
    }
    for (const item of scans) {
      const existing = union.get(item.slug)
      if (existing) {
        existing.after = item.scan
        existing.path = item.path
      } else union.set(item.slug, { slug: item.slug, path: item.path, after: item.scan })
    }
    const reportScreens: Record<string, unknown>[] = []
    for (const slug of [...union.keys()].sort()) {
      const entry = union.get(slug)!
      let diffPercent: number | undefined
      const beforeImage = join(shotsDir, `${slug}.before.png`)
      const afterImage = join(shotsDir, `${slug}.after.png`)
      if (existsRegular(beforeImage) && existsRegular(afterImage)) {
        try {
          const beforePng = decodePng(readFileSync(beforeImage))
          const afterPng = decodePng(readFileSync(afterImage))
          diffPercent = comparePng(beforePng, afterPng)
        } catch (error) {
          throw new Error(`screenshots for ${slug} could not be compared: ${oneLine(error)}`)
        }
      }
      reportScreens.push({
        slug,
        url: entry.path,
        ...(entry.before ? { before: entry.before } : {}),
        ...(entry.after ? { after: entry.after } : {}),
        ...(diffPercent !== undefined ? { diffPercent } : {}),
      })
    }
    mkdirSync(shotsDir, { recursive: true })
    writeFileSync(join(shotsDir, 'report.json'), `${JSON.stringify({ version: 1, screens: reportScreens }, null, 2)}\n`)
    rmSync(statePath, { force: true })
  } catch (error) {
    fail(oneLine(error))
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
}

interface ConsoleMsgLike {
  type: () => string
  text: () => string
}

interface PageLike {
  on: (event: string, handler: (arg: unknown) => void) => void
  goto: (url: string, options?: Record<string, unknown>) => Promise<unknown>
  evaluate: (fnOrSource: unknown) => Promise<unknown>
  close: () => Promise<void>
}

function normalizeImpact(value: unknown): A11yImpact {
  return typeof value === 'string' && (A11Y_IMPACTS as readonly string[]).includes(value)
    ? (value as A11yImpact)
    : 'moderate'
}

function toScan(entry: Record<string, unknown>): UiScan | undefined {
  if (!Array.isArray(entry.consoleErrors) || !Array.isArray(entry.a11y)) return undefined
  const consoleErrors = (entry.consoleErrors as unknown[]).filter(
    (v): v is string => typeof v === 'string' && v.trim() !== '',
  )
  const a11y: A11yIssue[] = []
  for (const raw of entry.a11y as unknown[]) {
    if (!isPlainObject(raw)) continue
    if (typeof raw.rule !== 'string' || typeof raw.selector !== 'string' || !raw.rule || !raw.selector) continue
    a11y.push({ rule: raw.rule, impact: normalizeImpact(raw.impact), selector: raw.selector })
  }
  return { consoleErrors, a11y }
}

function existsRegular(file: string): boolean {
  try {
    return lstatSync(file).isFile()
  } catch {
    return false
  }
}

function runTrace(args: string[]) {
  const [id, traceRoot = '.', ...rest] = args
  if (!id || rest.length > 0) return usage()
  if (id === '.' || id === '..' || /[/\\\0-\x1f\x7f]/.test(id)) {
    console.error(`Bad job id: ${id}`)
    process.exitCode = 1
    return
  }
  const traceLayout = layoutAt(traceRoot, process.env)
  const tracePaths = traceLayout.paths
  if (traceLayout.problems.length > 0) {
    for (const problem of traceLayout.problems) console.error(problem)
    process.exitCode = 1
    return
  }
  const relativeSpec = `${tracePaths.jobs}/${id}/spec.md`
  let spec: string
  try {
    spec = readFileSync(absPath(traceRoot, relativeSpec), 'utf8')
  } catch (error) {
    console.error(`${relativeSpec}: could not be read (${errorCode(error)})`)
    process.exitCode = 1
    return
  }
  let build = ''
  const relativeBuild = `${tracePaths.jobs}/${id}/build.md`
  try {
    build = readFileSync(absPath(traceRoot, relativeBuild), 'utf8')
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      console.error(`${relativeBuild}: could not be read (${errorCode(error)})`)
      process.exitCode = 1
      return
    }
  }

  const trace = traceAcceptance(spec, build)
  if (!trace.criteria.length && !trace.problems.length) {
    console.log('No numbered acceptance criteria.')
    return
  }
  if (trace.problems.length) {
    for (const problem of trace.problems) console.log(formatAcceptanceProblem(problem))
    process.exitCode = 1
    return
  }
  console.log(`All ${trace.criteria.length} acceptance criteria have evidence.`)
}
