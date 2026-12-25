# Changelog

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
