VERDICT: PASS
Round 3 only merges main into the branch (a570607) and rebuilds both bundles; the landing-queue security posture from round 2 is unchanged, SEC-1 stays fixed, and every AC has verified evidence.

## Findings
- [resolved] SEC-1 (engine/src/landingrun.ts, engine/src/landing.ts): out-of-range pids are still rejected (`MAX_PID`/`isPid` guard `pidExists`, `parseEntry` and `FACTORY_SESSION_PID`, and `pidExists` counts only `EPERM` as alive); present in both source and the rebuilt `core/{claude,opencode}/skills/factory/scripts/factory.cjs` bundles. No new findings.

```findings
- id: SEC-1
  status: resolved
```

## What I checked
- Round-3 delta (`git diff 057083d a570607`): only main's intake change (`engine/src/intake.ts`, `intake.test.ts`, SKILL intake text, README, CHANGELOG `0.4.1`), the conflict resolutions (`CHANGELOG.md` keeps `0.5.0` first, `package.json` stays `0.5.0`) and regenerated `factory.cjs` bundles. No landing-queue source changed after the round-2 review.
- Bundles: `cd engine && npm run check` exits 0, so both committed bundles are current with the merged engine source; `grep` confirms the `MAX_PID` guard is in both bundles.
- Tests: `cd engine && bun test test/landing.test.ts test/landingskill.test.ts test/contract.test.ts test/stageplan.test.ts` — 320 pass, 0 fail. `round-3/verify.md` has no `UNKNOWN` rows; `build.md` `## Acceptance evidence` has exactly one row for each of AC-1..AC-16 with matching test/check evidence.
- Scope/inputs: `git diff --name-only main...factory/008-landing-queue` contains no `.claude/`, `.opencode/` or `.river/` path; the committed `package.json` change is only the `0.5.0` version bump (uncommitted worktree `package.json`/`package-lock.json` is the documented local npm shim, not in the diff); `factory-cli.ts` keeps `child_process` out, and `landingrun.ts` still uses argument arrays, drops risky `GIT_*` env vars, validates SHAs/job ids/branch names, checks every path with `lstat`/`O_NOFOLLOW`, and fails hard on any git or `ps` error.
