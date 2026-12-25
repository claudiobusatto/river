VERDICT: PASS
All ten acceptance criteria hold in the code and tests; the branch diff touches only `core/` and `engine/`, both bundles are rebuilt, and engine plus root checks pass.

## Findings
No findings.

## Notes for the orchestrator

- Acceptance evidence: `build.md` has one `## Acceptance evidence` row for each of AC-1 through AC-10 (no unknown, duplicate or missing ids). I spot-checked the evidence against the code and tests rather than the claims: `engine/src/stageplan.ts` (`failedCheckIndex`, `validateBaseChecks`, `outcomeForFailedChecks`, `validateNewCheckFacts`, `REASONS`/`HUMAN_REASONS`) matches AC-1..AC-4 in both `routeBuiltin` and `routeCustom`; `engine/src/checkgate.ts` + `factory-cli.ts check-infra` match AC-5; `core/*/skills/factory/SKILL.md` gate, reason-table, Files and Container isolation text matches AC-6..AC-9 in both copies; AC-10's `git diff --name-only main..HEAD` lists exactly the 16 `core/` and `engine/` files (no root `.claude/`/`.opencode/`, no root `package.json`/`package-lock.json`).
- Round 1 verifier gap (AC-10 root `package.json`/`package-lock.json`) is resolved by commit `d0cab09`; the shim remains uncommitted in the worktree only and must not be committed.
- Checks run in the worktree (no repo settings file, so the factory default list): `npm ci` (root), `npm test` (root, 23 pass), `npm run typecheck` (root), `npm run build` (root) all exit 0; `cd engine && npm run build && npm run check && npm run typecheck && npm test` exits 0 (808 pass, 0 fail). `core/{claude,opencode}/skills/factory/scripts/{factory,sandbox}.cjs` are identical between copies and current after `npm run build`.
- Security review note: `isWorktreeName` plus the existing lstat `.git`/mountable-path checks keep `--worktree` a direct child folder with no traversal or symlink following; container name/label still use `--job <id>`. `classifyInfra` only regex-tests untrusted text and `check-infra` prints only the enum, never the input.
- Info only (not blocking, not tracked as findings): `NEW_CHECK_FACTS` in `engine/src/stageplan.ts:596` is unused; and malformed `baseChecks`/`infraRetries` values are validated only in the checks-failure branch, so an earlier terminal guard (builtin `failed: true`, or a custom gate stop) answers before the value error; the routing outcome in those paths is unchanged either way.
