ESCALATE
Stored risk is high, so this job escalates at every autonomy level even though reviews and checks pass.
## For you
why: The checks-gate change passes all reviews and both test suites and touches only `core/` and `engine/`, but the job is flagged high risk, so a person should review the `next` routing, the checks-gate text in both SKILL.md copies and the rebuilt script bundles before merging. Also do not commit the uncommitted root `package.json`/`package-lock.json` shim left in the worktree.
risk: high
autonomy: 3
rule: high-risk: stored risk is high (1038 lines changed; 1 rework round; 1 check fix attempt; 1 verifier failure; 5 test files changed)
risk reasons: 1038 lines changed; 1 rework round; 1 check fix attempt; 1 verifier failure; 5 test files changed
checks:
- Review engine/src/stageplan.ts new baseChecks/infraRetries validation and routing for the built-in and custom checks stages
- Review the `## Checks gate` sections in both core/*/skills/factory/SKILL.md copies: merge-base throwaway worktree, base-checks cache, infra retry, the two notes, and `--worktree` container rules
- Check engine/src/checkgate.ts classifyInfra and the `--worktree` validation in engine/src/isolation.ts and engine/scripts/sandbox-cli.ts
- Confirm the rebuilt core/*/skills/factory/scripts/{factory,sandbox}.cjs bundles match the engine build and that the worktree's uncommitted root package.json/package-lock.json shim is not committed
results:
- npm ci: pass
- npm test: pass
- npm run typecheck: pass
- npm run build: pass
- cd engine && npm test: pass
- AC-1: met
- AC-2: met
- AC-3: met
- AC-4: met
- AC-5: met
- AC-6: met
- AC-7: met
- AC-8: met
- AC-9: met
- AC-10: met
## Why
Rule order check:
1. Protected paths: `git diff --name-only main...factory/001-checks-gate-base-infra` lists only 16 files under `core/` and `engine/` (both `SKILL.md` copies, four script bundles, five engine source/CLI files, five engine test files). No repo-root `.claude/`, `.opencode/`, `.river/factory/` config, or CI files are touched. Not a protected-path escalation.
2. `alwaysEscalate`: there is no `.river/factory/factory.yaml` or `.river/factory/settings.json` in the repo root, so autonomy is the default 3 and there are no `alwaysEscalate` globs. No always-escalate match.
3. Stored risk in `job.json` is `high` with reasons "1038 lines changed", "1 rework round", "1 check fix attempt", "1 verifier failure", "5 test files changed". I did not lower it, and a `high` risk job escalates at every level 1 to 5 with rule `high-risk`. This decides the verdict.

Hard conditions, checked for the record (all clear):
- Last round reviews: `review-security.md`, `review-ux.md`, `review-ui.md` and `review-code.md` in `round-2/` all say `VERDICT: PASS`; no CHANGES.
- `review-ui.md` has `## Screenshots` with first non-empty line `none: no UI files changed`, which does not start with `not taken:`; it is not a screenshot escalation.
- Latest `round-2/verify.md`: `VERDICT: PASS`, every AC is `PASS` with no `UNKNOWN` row; there is no `round-2/scenarios.md` (no scenarios selected).
- Checks I ran in order in `/Users/claudiobusatto/github/river/.worktrees/001-checks-gate-base-infra` (repo defaults, no settings file): `npm ci` exit 0, `npm test` 23/23 pass, `npm run typecheck` exit 0, `npm run build` exit 0; also `cd engine && npm test` 808/808 pass. Build left no bundle changes in `git status`, so the committed bundles are current.
- Scope: diff matches the spec's Scope section (stageplan facts/reasons, checkgate, factory-cli check-infra, isolation/sandbox-cli `--worktree`, both SKILL.md gate updates, rebuilt bundles, tests). No dependency added. No `## Non-negotiable rules` violation (no secrets, no weakening/skipping of tests, no unneeded dependency). No `## Escalate when` item is touched (no dependency/toolchain change, no CI/deployment/factory-config change; the `core/` skill prose is the feature, not repo `.river/factory/` config; no stored-data change).
- Spec open questions: none.
- Risk raise: none, kept stored `high`.

Acceptance criteria from the spec (all met per `round-2/verify.md` and confirmed by the passing suites):
- AC-1: met — `next` returns `human`/`base-broken` with `checkFixes` unchanged in built-in and custom checks-stage plans; covered by the 150 passing `stageplan.test.ts` rows.
- AC-2: met — zero-only `baseChecks` follows the branch-failure path (`checks-failed`, `checkFixes` 0→1, 1→2, and 2→`checks-failed-after-fixes`), built-in and custom.
- AC-3: met — `infraRetries: 0` returns the same checks stage with `checks-infra-retry`, `infraRetries: 1` returns `human`/`infra`, counters unchanged, both plans.
- AC-4: met — invalid `baseChecks`/`infraRetries` facts rejected naming the fact; existing facts/transitions unchanged (full engine suite 808 pass).
- AC-5: met — `classifyInfra` and bundled `factory.cjs check-infra` return the three kinds and `null`, bad arguments exit 1 with stderr and empty stdout (`checkgate.test.ts` 7/7).
- AC-6: met — both `core/*/skills/factory/SKILL.md` copies pin the merge-base detached throwaway worktree, ordered preparation through the failed command, first-non-zero stop, unconditional `git worktree remove --force`, and merge-base+command cache reuse/preparation (`checksgate.test.ts` 21/21).
- AC-7: met — failed-command-only `check-infra` classification, retry once, retry exit 0 counts as pass, second infra failure stops with the `infra failure: ... after a retry` note and unchanged `checkFixes`, for branch and base commands, in both copies.
- AC-8: met — base failure calls `next` with `baseChecks`, stops with `base broken: <command> exited <code> on the merge base`, no builder resume, `checkFixes` unchanged, both reason-table rows present in both copies.
- AC-9: met — `sandbox.cjs` optional `--worktree <name>` validated as a safe direct child with lstat/`.git`/mountable checks, job label/cleanup preserved, nested-repo refusal, unchanged default behavior, and skill text restricts base commands to the sandbox with exit 125 treated as Docker failure (`isolation.test.ts` + `sandboxscript.test.ts` 96/96).
- AC-10: met — branch diff lists only `core/` and `engine/` paths (16 files), no repo-root `.claude/`/`.opencode/` edits, both core script bundles rebuilt and current, both SKILL.md copies share the gate text, engine suite 808/808 and root suite 23/23 pass.

Note for a person: the worktree has an uncommitted local shim (modified root `package.json` and untracked root `package-lock.json`) that is not in the branch diff; it exists only so the factory default root CHECKS can run here and must not be committed.

Because the stored risk is `high`, the verdict is ESCALATE (rule `high-risk`) despite all hard conditions being satisfied.
