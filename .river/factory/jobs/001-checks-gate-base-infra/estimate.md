ESTIMATE: 480
Pure routing facts in stageplan.ts plus a new classifier module, `--worktree` sandbox support, and a sizeable rewrite of the checks-gate prose in two SKILL.md copies with matching text tests

## Breakdown
- `stageplan.ts` new facts (`baseChecks`, `infraRetries`), reasons, validation and routing for built-in and custom plans with test rows: 70
- New `engine/src/checkgate.ts` `classifyInfra`, `factory-cli` `check-infra` subcommand, new `checkgate.test.ts` and bundle rebuild: 55
- `isolation.ts` worktree-name validator and `sandbox-cli.ts` `--worktree` for `run`/`check`, with validator and fake-docker tests: 100
- Checks-gate orchestration prose in both `core/*/skills/factory/SKILL.md` (base worktree rerun, merge-base, cache, infra retry, notes, reason table, Files, container commands): 110
- `checksgate.test.ts` text assertions and parity updates for the new gate rules: 75
- Rebuild bundles, run build/check/typecheck/tests across engine and repo root, fix fallout: 70
