VERDICT: PASS
Round 1 blocker (revived turn after resume-takeover then leave) and major (untested scenario guard) are both fixed, checks pass, and the acceptance evidence matches the code and the run.

## Findings
No open findings.

Round 1 findings re-checked against `057083d` and the current worktree:

- LAND-1 resolved: `engine/src/landing.ts` `turnEnded` now ends a turn whose job has no queue entry before the alive/claim checks, and `engine/src/landingrun.ts` `runLeave` releases a turn for the job being left when this session owns it, the holder is dead, the entry is already gone, or the entry no longer matches the turn (`!sameClaim`). The takeover path (`sameClaim` false) and the crash path (entry gone) both release; the "only that session can leave" guard on a live entry owned by another session still holds. `engine/test/landing.test.ts` now covers resume takeover then `leave` without taking (`.turn-2` released, next job's `take` returns `{turn:true}`) and a turn with a missing entry (`turnEnded` true, next job takes).
- LAND-2 resolved: `scenarioFindings` has a pure test, and AC-7 `inspect` cases cover a resolution-only scenario modify, add and delete (`testsChanges: true`, `scenarios: <path> changed`) plus approved-diff and clean-base scenario changes (`testsChanges: false`).

Checks run in the worktree: root default CHECKS (`npm ci`, `npm test` 23 pass, `npm run typecheck`, `npm run build`) exit 0; `engine/` `npm run build`, `npm run check`, `npm run typecheck`, `npm test` exit 0 with 954 pass, 0 fail (23 files); targeted `test/landing.test.ts` + `test/landingskill.test.ts` 59 pass, 0 fail. `git diff --name-only main...factory/008-landing-queue` lists no `.claude/`, `.opencode/` or `.river/` paths, and the build left the committed bundles unchanged (only the spec-allowed uncommitted root npm shim remains in the worktree). The `## Acceptance evidence` block names AC-1 through AC-16 once each with evidence matching the spec proofs and the actual tests.

```findings
- id: LAND-1
  status: resolved
- id: LAND-2
  status: resolved
```
