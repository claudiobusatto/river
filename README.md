# river

The shared software factory: its foundations, agents, `/factory` skill and practices, in one place. Every repo that
uses the factory installs a version of it, extends it with its own practices, and updates when river improves.

- [FOUNDATIONS.md](FOUNDATIONS.md): the rules no repo may change (a spec comes before a build, every build is reviewed
  and approved before it lands, ...).
- [docs/roadmap.md](docs/roadmap.md): what comes next.

## What lives where

```
river/
  engine/          TypeScript source of factory.cjs and sandbox.cjs, with its own build and tests
  core/claude/     agents/, skills/factory/ (SKILL.md, scripts/factory.cjs, sandbox.cjs, schema, template)
  core/opencode/   the same for OpenCode, plus commands/factory.md
  templates/       first-time files of a repo: constitution.md, learnings.md, backlog.md
  proposals/       lessons sent back by repos, waiting for review
  bin/ lib/        the river CLI (node and git, no dependencies)
```

In a repo:

```
.river/factory/                  the repo's own factory: constitution, factory.yaml, learnings, backlog, jobs
.river/overrides/agents/*.md     the repo's extensions of core agents (all harnesses)
.river/overrides/claude/agents/  ... for one harness only (also opencode/)
.river/lock.json    which river version is installed, its URL, and the hash of every managed file
.river/local.json   where your own river clone is; only for this machine, ignored by git
.claude/agents, .claude/skills/factory, .opencode/...   generated: never edit them, they are in the lock
.vscode/settings.json            "factory.factoryDir": ".river/factory", so the engine and the extension find it
```

## Get river

You need git and Node 20 or newer.

```sh
git clone https://github.com/claudiobusatto/river.git
cd river
npm link        # puts the `river` command on your PATH
```

Without `npm link`, run `node <path to your river clone>/bin/river.mjs` wherever this page says `river`. To get new
versions later, run `git pull --tags` in the clone, then `river update` in each repo.

## Commands

```sh
river init [repo]          # install: generated files, .river/factory/ boilerplate, lock
river sync [repo]          # re-apply the locked version after you edit .river/overrides/
river update [repo]        # move to the latest vX.Y.Z tag (--ref v1.2.0 for a given one)
river status [repo]        # installed vs latest version, lessons waiting to be promoted
river doctor [repo]        # hand edits, bad overrides, and the foundations on factory.yaml stages
river promote [repo]       # send "factory:" lessons to river as a proposal branch (--pr opens a PR)
```

All of them take `--dry-run` where they write. `init`, `sync` and `update` stop and write nothing when a managed
file was edited by hand or an older copy is in the way; `--adopt` backs it up to `.river/overrides/.adopted/` and
replaces it, so you can turn the difference into an override. Before the first tag exists, use `--ref worktree` to
install this checkout as it is.

## Install in a new repo

For a repo with no factory yet. The repo should be a git repo with a `main` branch.

1. **Preview, then install.** From the repo root:

   ```sh
   river init . --dry-run   # lists every file, writes nothing
   river init .             # the latest vX.Y.Z tag
   ```

   It writes `.claude/` and `.opencode/` (agents and the `/factory` skill), `.river/lock.json`, the
   boilerplate `.river/factory/{constitution,learnings,backlog}.md`, `"factory.factoryDir": ".river/factory"` in
   `.vscode/settings.json`, and the factory lines in `.gitignore` (`.worktrees/`, `.river/factory/.lock`,
   `.river/factory/jobs/*/logs/`, `.river/local.json`). Nothing that exists is overwritten. Pass `--harness claude` for Claude Code only.
   If `.vscode/settings.json` has comments, `init` cannot edit it: add the key by hand.
2. **Onboard.** Open Claude Code (or OpenCode) in the repo and run `/factory onboard`. It proposes
   `.river/factory/factory.yaml` (checks, preview, merge mode) and writes it after your yes.
3. **Write the constitution.** Fill in the `TODO` lines of `.river/factory/constitution.md`: what the project is, its
   checks, its non-negotiable rules, what each reviewer looks at, and when to escalate. The rest is a generic default.
4. **Check.** `river doctor .` must end with `ok: lock, overrides and foundations hold`.
5. **Commit** everything above. Add ideas to `.river/factory/backlog.md`, and run `/factory next`.

## Move an existing factory

For a repo that already has a copied factory (`.claude/agents`, `.claude/skills/factory`, `.opencode/`, `.river/agents`
or a `factory/` folder). Work on a branch, and commit or stash unrelated changes first.

1. **Move the repo's own files** to `.river/factory/`, if they are in `factory/`:
   `git mv factory .river/factory`. Then change `factory/.lock` and `factory/jobs/*/logs/` in `.gitignore` to the
   `.river/factory/` paths (or delete those lines: `init` adds them).
2. **Remove symlinks into the old copies.** `init` never writes through a symlink. For example
   `git rm .claude/agents .claude/skills .claude/commands .opencode`, then `git rm -r .river/agents .river/skills
   .river/commands` when those folders hold the old copies.
3. **Keep what was really customized.** Compare the old agents with `core/` here. Project facts go into
   `.river/factory/constitution.md`; changes to how an agent works go into `.river/overrides/agents/<name>.md` (see
   "Extending a repo's factory"). Stage settings stay in `factory.yaml`.
4. **Install over the old copies.** `init . --dry-run` lists each old file in the way as a conflict.
   `init . --adopt` copies each one to `.river/overrides/.adopted/<path>` and replaces it, so nothing is lost; delete
   that folder once you have kept what matters (git history has the old files too).
5. **Check and commit:** `doctor .`, run the repo's own tests, commit, merge.

## Extending a repo's factory

Only agents are overridable. The skill, its scripts and commands are the foundation (F12). An override is a markdown
file named after the agent:

```markdown
---
mode: extend        # extend (default) | prepend | replace
model: sonnet       # any frontmatter key replaces the core agent's
---
Run `cargo clippy` before you write build.md, and keep `src/domain/` free of framework code.
```

- `extend` appends the body under `## Project additions`; `prepend` puts it first under `## Project context`;
  `replace` makes it the whole prompt. With `extend` and `prepend` the repo still gets every improvement to the core
  prompt on `update`.
- A file with no core agent of that name adds a new agent (it needs `name` and `description`).
- Stages, their prompts, reviewers, checks and models are set in `.river/factory/factory.yaml`, as before.
  `doctor` checks that the stages keep F1–F3.

## Landing queue

Approved jobs land one at a time, in approval order; the queue lives in `.river/factory/.landing/`. Only the job
whose turn it is merges the base branch, resolves a conflict and lands, while the others keep building and
reviewing. When its base merge conflicts, the builder resolves the conflict, CHECKS run and one reviewer reads only
what the resolution changed, and the job lands on its original approval; a job can land with conflict edits that no
person has seen. A resolution stops at `needs-human` and gives up its turn when it is unfinished, the checks fail,
the reviewer rejects it, tests were removed or skipped, or it touches a protected or `alwaysEscalate` path the
approved diff did not touch. A live session keeps its turn however long it takes; to free a stuck turn, continue
that session or close it (the waiting job names the holder and its pid), or run `/factory resume <holder id>`. The queue
needs git 2.35 or newer and git 2.38 for `git merge-tree --write-tree`.

## Intakes

An intake looks for work and adds it to the backlog. It is a file in the repo, `.river/factory/intakes/<name>/intake.md`:

```markdown
---
schedule: 0 10 * * *   # five-field cron, local time
to: ideas              # ideas (default): a person picks | ready: joins the queue
model: opus            # Claude model, or provider/model for OpenCode
maxItems: 5
---
Review the codebase. Find bugs, risky code and worthwhile improvements.
```

`/factory intake <name>` runs it now. River has no scheduler: factory-app starts it at its time.

## How improvements flow

1. **Down**: change core/ here, add a CHANGELOG entry, bump `package.json`, commit, tag `vX.Y.Z`. Each repo runs
   `river update`, and its overrides are applied again on top.
2. **Up**: the retro agent starts a lesson with `factory:` when it is about the factory itself, not the repo.
   `river promote` writes those lessons to `proposals/<date>-<hash>.md` on a `proposal/...` branch of your river
   clone. You review it like any change: move the lesson into a prompt, the skill or a template, or reject it, then
   merge. Each lesson is promoted once (its hash is in the repo's lock).

   A lesson is only valuable here when it is generic enough for other projects to benefit from, so it never mentions
   anything project-specific: no names, business domain, file paths, code, job ids, URLs or spec details. Proposals
   leave out the repo's name and the job id. `river promote --pr` also pushes the branch and opens a pull request, so
   it shows the exact text and where it goes, and asks a person to type `publish`. It refuses to run without a
   terminal, so an agent or a script cannot publish by accident.

## Engine

The `/factory` skill runs two scripts in every repo river installs into, so they ship with it:

- `factory.cjs` reads the settings, freezes each job's plan and chooses the next stage (F4, F5).
- `sandbox.cjs` runs a job's commands in a Docker container when a repo asks for container isolation.

Both are built from `engine/` and committed, so installing river needs no build. Never edit them by hand: change
`engine/`, then build and commit the result. Only this step needs npm packages, and [Bun](https://bun.sh) for its tests.

```sh
cd engine
npm ci
npm run build       # writes core/*/skills/factory/scripts/*.cjs
npm run typecheck
npm test            # bun test; also fails when a committed script is stale
```

## Tests

```sh
npm test     # in the root: the river CLI, against temp git repos. The engine has its own tests, above
```

## Licence

[PolyForm Noncommercial 1.0.0](LICENSE.md): you may use, change and share river for any noncommercial purpose.
Commercial use needs written approval first: open an issue in this repo to ask. The scripts in
`core/*/skills/factory/scripts/` include the `yaml` library under its own licence, printed at the top of each file.
