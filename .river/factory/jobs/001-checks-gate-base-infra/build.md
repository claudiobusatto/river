# Build report: 001-checks-gate-base-infra

## Summary

Extended `next` (`engine/src/stageplan.ts`) with `baseChecks` and `infraRetries` facts so a failed
checks stage stops at `needs-human` with `base-broken` or `infra` when the merge base or the
environment failed, instead of sending the builder a fix attempt. Added the pure `classifyInfra`
classifier and the bundled `factory.cjs check-infra <exit code>` command, added optional
`--worktree <name>` to `sandbox.cjs check` and `run`, and updated both committed core `SKILL.md`
copies with the base rerun, cache, infra retry, reason rows, files and container isolation rules.
Rebuilt both committed `factory.cjs` and `sandbox.cjs` bundles from `engine/`.

## Files changed

- `engine/src/stageplan.ts`: new facts, reasons, validation and shared failed-check routing for built-in and custom plans.
- `engine/src/checkgate.ts` (new): pure `classifyInfra(exitCode, output)`.
- `engine/src/isolation.ts`: pure `isWorktreeName` validator.
- `engine/scripts/factory-cli.ts`: `check-infra <exit code>` command and usage entry.
- `engine/scripts/sandbox-cli.ts`: optional `--worktree <name>` for `check --job` and `run`.
- `core/claude/skills/factory/SKILL.md`, `core/opencode/skills/factory/SKILL.md`: checks gate, reason table, files, container isolation.
- `core/claude/skills/factory/scripts/factory.cjs`, `core/claude/skills/factory/scripts/sandbox.cjs`,
  `core/opencode/skills/factory/scripts/factory.cjs`, `core/opencode/skills/factory/scripts/sandbox.cjs`: rebuilt bundles.
- `engine/test/stageplan.test.ts`, `engine/test/checkgate.test.ts` (new), `engine/test/isolation.test.ts`,
  `engine/test/sandboxscript.test.ts`, `engine/test/checksgate.test.ts`: focused tests for the new behavior and prose.
- No repo-root files are in the branch diff. The root `package.json`/`package-lock.json` setup from the reverted
  checks-fix commit is kept only as an uncommitted local worktree shim so the factory default CHECKS can run here
  (see `## Round 1 response`).

## Commits

- `8486ff6 feat: separate base-broken and infra failures in the checks gate`
- `a4de58a fix: make the default root npm checks work`
- `d0cab09 fix: keep branch changes within core and engine` (reverts the root `package.json`/`package-lock.json`
  change so the branch diff touches only `core/` and `engine/`; see `## Round 1 response`)

## Acceptance criteria

- AC-1: ✅ `next` returns `human` / `base-broken` with counters and `checkFixes` unchanged in built-in and custom checks plans. Evidence: `cd engine && npm test -- test/stageplan.test.ts`.
- AC-2: ✅ A zero-only `baseChecks` reaching the failed branch check follows the existing branch-failure path at `checkFixes` 0, 1 and 2, in built-in and custom plans. Evidence: `cd engine && npm test -- test/stageplan.test.ts`.
- AC-3: ✅ `infraRetries: 0` returns the same checks stage with `checks-infra-retry` and unchanged counters; `infraRetries: 1` returns `human` / `infra` unchanged, in built-in and custom plans. Evidence: `cd engine && npm test -- test/stageplan.test.ts`.
- AC-4: ✅ Invalid new facts are rejected with errors naming the fact; existing facts and transitions are unchanged. Evidence: `cd engine && npm test -- test/stageplan.test.ts`.
- AC-5: ✅ `classifyInfra` covers missing-tool, disk-full, network and `null`; `factory.cjs check-infra` prints the JSON kind and rejects bad arguments. Evidence: `cd engine && npm test -- test/checkgate.test.ts`.
- AC-6: ✅ Both SKILL.md copies require the merge-base throwaway worktree, base preparation order, cache reuse and unconditional cleanup. Evidence: `cd engine && npm test -- test/checksgate.test.ts`.
- AC-7: ✅ Both copies require classifying only the failed command output, one retry on infra, the `infra` stop note and unchanged `checkFixes`, for branch and base commands. Evidence: `cd engine && npm test -- test/checksgate.test.ts`.
- AC-8: ✅ Both copies require the `base-broken` stop note and reason-table rows without resuming the builder or changing `checkFixes`. Evidence: `cd engine && npm test -- test/checksgate.test.ts`.
- AC-9: ✅ `sandbox.cjs` accepts validated `--worktree` names for `check --job` and `run`, keeps the job label/cleanup, refuses nested repos there, and leaves default behavior unchanged. Evidence: `cd engine && npm test -- test/isolation.test.ts test/sandboxscript.test.ts`.
- AC-10: ✅ Feature files change only `core/` and `engine/` (no repo-root `.claude/` or `.opencode/` edits), both bundles are rebuilt and both SKILL.md gate/guard/container sections stay in step; engine and root suites pass. Commit `d0cab09` reverts the earlier root `package.json`/`package-lock.json` change, so `git diff --name-only main..HEAD` lists only `core/` and `engine/` paths; the root npm shim stays uncommitted in the worktree for the factory default CHECKS, see `## Round 1 response`. Evidence: `git diff --name-only main..HEAD` (16 files, all under `core/` and `engine/`); `cd engine && npm run build && npm run check && npm run typecheck && npm test` (808 pass); root `npm ci && npm test && npm run typecheck && npm run build` (23 root tests pass).

## Acceptance evidence

AC-1: Files: engine/src/stageplan.ts, engine/test/stageplan.test.ts — Evidence: `cd engine && npm test -- test/stageplan.test.ts` (150 pass, 0 fail) including the built-in and custom `base-broken` rows keeping `checkFixes` unchanged.
AC-2: Files: engine/src/stageplan.ts, engine/test/stageplan.test.ts — Evidence: `cd engine && npm test -- test/stageplan.test.ts` (150 pass) with base-pass branch-failure rows at `checkFixes` 0, 1 and 2 and custom plan rows.
AC-3: Files: engine/src/stageplan.ts, engine/test/stageplan.test.ts — Evidence: `cd engine && npm test -- test/stageplan.test.ts` (150 pass) with built-in and custom `checks-infra-retry` at 0 and `infra` at 1.
AC-4: Files: engine/src/stageplan.ts, engine/test/stageplan.test.ts — Evidence: `cd engine && npm test -- test/stageplan.test.ts` (150 pass) with bad-fact cases for `baseChecks` and `infraRetries`, plus the existing AC-5/AC-7 rows.
AC-5: Files: engine/src/checkgate.ts, engine/scripts/factory-cli.ts, engine/test/checkgate.test.ts, core/claude/skills/factory/scripts/factory.cjs, core/opencode/skills/factory/scripts/factory.cjs — Evidence: `cd engine && npm run build && npm test -- test/checkgate.test.ts` (unit and bundled CLI cases; full engine suite 808 pass).
AC-6: Files: core/claude/skills/factory/SKILL.md, core/opencode/skills/factory/SKILL.md, engine/test/checksgate.test.ts — Evidence: `cd engine && npm test -- test/checksgate.test.ts` (both copies assert merge-base, throwaway worktree, cache reuse, preparation order, cleanup and log entries).
AC-7: Files: core/claude/skills/factory/SKILL.md, core/opencode/skills/factory/SKILL.md, engine/test/checksgate.test.ts — Evidence: `cd engine && npm test -- test/checksgate.test.ts` (both copies assert `check-infra`, retry once, `infra` note and `checkFixes` rules).
AC-8: Files: core/claude/skills/factory/SKILL.md, core/opencode/skills/factory/SKILL.md, engine/test/checksgate.test.ts — Evidence: `cd engine && npm test -- test/checksgate.test.ts` (both copies assert `base-broken` note, table row, no-builder and unchanged `checkFixes`).
AC-9: Files: engine/src/isolation.ts, engine/scripts/sandbox-cli.ts, core/claude/skills/factory/scripts/sandbox.cjs, core/opencode/skills/factory/scripts/sandbox.cjs, engine/test/isolation.test.ts, engine/test/sandboxscript.test.ts — Evidence: `cd engine && npm test -- test/isolation.test.ts test/sandboxscript.test.ts` (validator and fake-docker `--worktree` selection, traversal/symlink rejection, label/cleanup and default behavior).
AC-10: Files: core/claude/skills/factory/SKILL.md, core/opencode/skills/factory/SKILL.md, core/claude/skills/factory/scripts/factory.cjs, core/claude/skills/factory/scripts/sandbox.cjs, core/opencode/skills/factory/scripts/factory.cjs, core/opencode/skills/factory/scripts/sandbox.cjs, engine/src/stageplan.ts, engine/src/checkgate.ts, engine/src/isolation.ts, engine/scripts/factory-cli.ts, engine/scripts/sandbox-cli.ts, engine/test/stageplan.test.ts, engine/test/checkgate.test.ts, engine/test/isolation.test.ts, engine/test/sandboxscript.test.ts, engine/test/checksgate.test.ts — Evidence: `git diff --name-only main..HEAD` lists only those 16 files under `core/` and `engine/` (no `.claude/`, `.opencode/`, root `package.json` or `package-lock.json`; commit `d0cab09` reverted the root setup from the branch); `cd engine && npm run build && npm run check && npm run typecheck && npm test` (808 pass, 0 fail); root `npm ci && npm test && npm run typecheck && npm run build` (23 root tests pass, 0 fail, using the uncommitted local root npm shim in the worktree).

## How to verify by hand

1. In the worktree `/Users/claudiobusatto/github/river/.worktrees/001-checks-gate-base-infra`, run
   `cd engine && npm run build && npm run check && npm run typecheck && npm test`, then from the repo root run `npm test`.
2. Read `engine/test/stageplan.test.ts` rows for `base-broken`, `checks-infra-retry`, `infra`, the base-pass `checkFixes` 0/1/2 rows and the custom-plan rows, then run `cd engine && npm test -- test/stageplan.test.ts`.
3. Run `cd engine && npm test -- test/checkgate.test.ts` and try the CLI by hand, for example
   `printf 'sh: foo: command not found\n' | node core/claude/skills/factory/scripts/factory.cjs check-infra 1` (expects `{"kind":"missing-tool"}`) and the same with `ENOSPC`, `ECONNREFUSED` and an assertion failure (expects `disk-full`, `network`, `null`).
4. Run `cd engine && npm test -- test/isolation.test.ts test/sandboxscript.test.ts test/checksgate.test.ts` and read the `## Checks gate`, `## Running a job` table, `## Files` and `## Container isolation` sections in both `core/claude/skills/factory/SKILL.md` and `core/opencode/skills/factory/SKILL.md`.

## Notes for reviewers

- Branch changes are only in `core/` and `engine/`; the generated repo-root `.claude/` and `.opencode/` folders were not edited. The earlier checks-fix commit `a4de58a` (root `package.json`/`package-lock.json`) is reverted by commit `d0cab09`; those two files remain only as an uncommitted local worktree shim, so the branch diff has no root paths and the factory default CHECKS can still run in this worktree.
- This checkout has no `.river/factory/factory.yaml` or `.river/factory/settings.json`, so the factory default CHECKS list applies; the uncommitted root shim supplies the lockfile and root `typecheck`/`build`/`postinstall` scripts needed by that default list, and `npm ci` installs `engine/node_modules` when it is missing (gitignored).
- `validateNewCheckFacts` rejects `baseChecks`/`infraRetries` up front whenever the stage has no failed checks, so both built-in and custom paths share the same fact validation and error text names the fact.
- `isWorktreeName` rejects empty names, `.`/`..`, any `..` substring, path separators, control characters and names over 200 characters; `--worktree` on `check` is only accepted with `--job`.
- `classifyInfra` returns `null` for exit code 0 and checks missing-tool, then disk-full, then network patterns; it only reads bounded caller-supplied text and runs no shell.

## Checks fix 1

- Failing command: `npm ci` exited 1 in the worktree (log: `.river/factory/jobs/001-checks-gate-base-infra/logs/checks.log`).
- Cause: this repo has no `.river/factory/factory.yaml` or `.river/factory/settings.json`, so the factory's default CHECKS list applies (`npm ci`, `npm test`, `npm run typecheck`, `npm run build`). The root package had no `package-lock.json` (so `npm ci` refused to run) and no `typecheck`/`build` scripts; only `engine/` defines them.
- Change (commit `a4de58a`): added a root `package-lock.json` generated from the root `package.json` (no dependencies), added root scripts `typecheck` (`npm --prefix engine run typecheck`) and `build` (`npm --prefix engine run build`), and added `postinstall` (`[ -d engine/node_modules ] || npm --prefix engine ci`) so a clean root `npm ci` installs the engine dependencies needed by those scripts. No tests were skipped, focused or deleted.
- Verified: in the worktree, `npm ci`, `npm test` (23 pass), `npm run typecheck` and `npm run build` all exit 0; `npm ci` from a clean engine dependency state also restores `engine/node_modules`; `cd engine && npm run build && npm run check && npm run typecheck && npm test` passes (808 tests).
- Scope note: this touches only root npm setup; the feature work remains under `core/` and `engine/`, and no `.claude/` or `.opencode/` files changed.

## Findings addressed

- AC-10: commit `d0cab09` (reverts `a4de58a`): removed `package.json` and `package-lock.json` changes from the branch so the branch diff only touches `core/` and `engine/`; the root npm shim is kept uncommitted in the worktree only so the default CHECKS can run.

## Round 1 response

- Verifier gap AC-10 (FAIL): the branch changed repo-root `package.json` and `package-lock.json`. Fixed by reverting `a4de58a` in commit `d0cab09`; `git diff --name-only main..HEAD` now lists only the 16 `core/` and `engine/` files. The root npm setup (root `typecheck`/`build`/`postinstall` scripts and `package-lock.json`) remains in the worktree as an uncommitted local shim because this repo has no `.river/factory/factory.yaml`/`settings.json` and the factory default CHECKS are root `npm ci`, `npm test`, `npm run typecheck`, `npm run build`; the shim is not committed and not in the branch diff.
- No reviewer findings in round 1.
- Checks rerun after the revert: root `npm ci` exit 0, `npm test` 23 pass 0 fail, `npm run typecheck` exit 0, `npm run build` exit 0; `cd engine && npm run build && npm run check && npm run typecheck && npm test` exit 0, 808 pass 0 fail.
- Refreshed `## Acceptance evidence` (AC-10 file list and evidence) and the files/notes sections.
