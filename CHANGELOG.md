# Changelog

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
