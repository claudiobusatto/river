# Changelog

## 0.5.0

Run `river update` in each repo. Finish or restart any session that is running the factory: an older skill does not
know the landing queue, and a session still on the old steps ignores its turn.

- Approved jobs land one at a time, in approval order, kept in `factory/.landing/` (local state, no repo setup
  needed). Only the job whose turn it is may merge the base branch, resolve a conflict and land; other jobs keep
  building and reviewing. In `pr` mode the turn ends at the push.
- When the job whose turn it is conflicts with the base branch, the builder merges the base branch and resolves the
  conflict without a person. CHECKS run, then one reviewer reads only what the resolution changed with the spec as
  context. When both pass, the job lands on its original approval, with no new full review round.
- **A job can land with conflict edits that no person has seen.** This relaxes F3: an approval survives one
  conflict resolution that passed the checks and one reviewer. Code changed after approval, a second conflict on the
  same approval, a failed or rejected resolution, and a stopped or reworked job still need a new approval.
- A resolution that stops gives up the turn and sends the job to `needs-human` with a note that says why and what to
  do next: when it is unfinished, the checks fail after the usual fix attempts, the reviewer rejects it, tests were
  removed or skipped, or it touches a protected or `alwaysEscalate` path that the approved diff did not touch.
- The queue needs git 2.35 or newer (`git show --remerge-diff`) and git 2.38 or newer
  (`git merge-tree --write-tree`). A git command that fails or is unsupported stops the job; it never counts as a
  pass.

## 0.4.1

Run `river update` in each repo.

- Intakes accept an OpenCode `provider/model` id as well as a Claude model in `intake.md`. A Claude model runs the
  intake on Claude Code; an OpenCode model runs it on OpenCode with `--model`.

## 0.4.0

Run `river update` in each repo.

- Intakes: sources that add backlog items. `factory/intakes/<name>/intake.md` holds a schedule, a model, a limit, where
  the items go (`ideas` or `ready`) and a prompt. `/factory intake <name>` runs one. A client such as factory-app starts
  it on its schedule.
- An idea can join the queue without a refine interview: a person moves it out of `## Ideas` as it is. The engine has
  `moveToRefined` for this, and the `/factory` skill says so.
- The engine's settings writer can also change `maxParallel`, `defaults.harness` and a worker's `command` and `timeoutMin`
  (`writeFactorySettings`), for clients with a settings page.

## 0.3.0

Run `river update` in each repo.

- The engine's TypeScript source, build and tests live in `engine/`.
- The lock records river's URL, never a path on your machine. A local checkout goes in `.river/local.json`, which git
  ignores; an older lock is cleaned on the next `sync` or `update`.

## 0.2.0

First public version.

- The factory method for Claude Code and OpenCode: agents, the `/factory` skill and its engine.
- `river init | sync | update | status | doctor | promote`, with a per-repo lock and overrides for agents.
- FOUNDATIONS.md: rules no repo may change; `doctor` checks F1-F3 on `stages:` plans.
- Templates for `.river/factory/`: constitution, learnings, backlog.
- `promote --pr` shows what it will publish and asks a person to confirm. Proposals no longer name the repo or the job,
  and agents are told that `factory:` lessons must be generic.
- Fixed the GitHub Actions template: its "Save job records" step had a syntax error and always failed.
- Licensed under PolyForm Noncommercial 1.0.0.
