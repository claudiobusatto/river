ESCALATE
Stored risk is `high`, which no autonomy level approves; all round-3 reviews PASS and the checks pass.

## For you
why: Everything in this landing-queue job passes review and checks, including the round-3 merge of main and rebuilt bundles, but the job's stored risk score is `high` so it needs your approval. Check the `core/` skill and agent changes and the `package.json` 0.5.0 bump in `git diff main...factory/008-landing-queue` before landing.
risk: high
autonomy: 3
rule: high-risk: stored risk is high (level 3 allows low or medium only)
risk reasons: sensitive path (package.json): package.json; 2 rework rounds; 8032 lines changed; 5 test files changed; touches config or dependency files
checks:
- Read the `## Landing queue` section in both `core/{claude,opencode}/skills/factory/SKILL.md` copies and confirm the queue, stop and resume steps match the spec.
- Confirm `package.json`'s only committed change is the spec-required version bump to 0.5.0.
- Confirm FOUNDATIONS.md F3 and CHANGELOG.md `## 0.5.0` state the relaxed rule (a job can land with conflict edits no person has seen).
- Confirm the round-3 merge kept main's intake change intact and both committed `factory.cjs` bundles match `engine/` source.
results:
- npm ci: pass
- npm test: pass
- npm run typecheck: pass
- npm run build: pass
- cd engine && bun test test/landing.test.ts test/stageplan.test.ts test/landingskill.test.ts test/contract.test.ts test/retro.test.ts: pass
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
- AC-11: met
- AC-12: met
- AC-13: met
- AC-14: met
- AC-15: met
- AC-16: met

## Why

This is a conflict-rework pass: round 2's human note (`fix conflicts and merge`, `round-2/review-human.md` CHANGES) asked the job to merge `main` (`84b1f87`, the OpenCode intake fix) into `factory/008-landing-queue`, which it did in merge commit `a570607` and rebuilt both committed `factory.cjs` bundles from source. Local and `pr` merge modes are both covered by the skill text and end-to-end tests.

Checks run in `/Users/claudiobusatto/github/river/.worktrees/008-landing-queue`, in CHECKS order (repo settings had no `checks` key, so the default root list applied, running with the documented uncommitted worktree npm shim):
- `npm ci` exit 0
- `npm test` exit 0 (23 pass, 0 fail)
- `npm run typecheck` exit 0
- `npm run build` exit 0 (committed bundles unchanged)
- `cd engine && bun test test/landing.test.ts test/stageplan.test.ts test/landingskill.test.ts test/contract.test.ts test/retro.test.ts` exit 0 (344 pass, 0 fail)

Round-3 evidence:
- All four last-round reviews are `VERDICT: PASS` (`review-code.md`, `review-security.md`, `review-ui.md`, `review-ux.md`). All prior findings (LAND-1, LAND-2, SEC-1, UX-1, UX-2, UX-3, test-guard) are marked resolved and re-verified.
- `round-3/verify.md` reports `VERDICT: PASS` with no UNKNOWN rows; AC-1 through AC-16 all PASS. No scenarios were selected, so there is no `scenarios.md`.
- `review-ui.md` has a `## Screenshots` section whose first non-empty line is `none: no UI files changed`, not `not taken:`, so no screenshot escalation applies.
- Diff scope: `git diff --name-only main...factory/008-landing-queue` lists only `CHANGELOG.md`, `FOUNDATIONS.md`, `README.md`, `package.json`, `core/claude/...`, `core/opencode/...` and `engine/...`. No `.claude/`, `.opencode/`, `.river/` or other protected path is touched, and `alwaysEscalate` is empty. The committed `package.json` change is only the spec-required 0.5.0 version bump; the worktree `package.json` scripts and `package-lock.json` are the uncommitted local shim from earlier jobs (still uncommitted after my checks).
- No dependency added; the constitution's `## Escalate when` items and non-negotiable rules are not broken. The spec's relaxation of the "no unseen conflict edits" rule is documented in FOUNDATIONS.md F3 and CHANGELOG.md 0.5.0 as required.

Acceptance criteria checked:
- AC-1: met — landing tests cover approval-order turn taking and multi-process races.
- AC-2: met — liveness cases with real processes and injected start times, dead/reused pid handover.
- AC-3: met — turn ends on leave/needs-human/pr-open/merged-without-worktree, not on unreadable job.json.
- AC-4: met — transition table cases for built-in and custom plans.
- AC-5: met — exhaustive fact matrix proves no `land` without approval, changed check, guard, or resolution review pass.
- AC-6: met — accept/reject cases for approved commit, clean base merge and recorded resolution.
- AC-7: met — unfinished merge, lost/skipped tests, scenario and guarded-path findings positive and negative cases.
- AC-8: met — `landing diff` shows conflict edits and fixes, not clean merges.
- AC-9: met — end-to-end two conflicting jobs both land with one approval each, local and pr modes.
- AC-10: met — stop gives up the turn; death in each resolution step lets next job land, resume lands the first.
- AC-11: met — skill text/order assertions for both merge modes, lock boundaries, leave ordering, approval clearing.
- AC-12: met — one reviewer with only spec and diff; shared sentence in all eight reviewer files and custom contract.
- AC-13: met — every stop note has a reason and Next action; audit events are values only.
- AC-14: met — conflict rework a person starts still ends at `conflict-rework`.
- AC-15: met — FOUNDATIONS.md and CHANGELOG.md state the relaxed rule; version 0.5.0.
- AC-16: met — bundles current, no protected paths in the diff, all checks and tests pass.

Decision: despite all hard conditions passing, the stored `risk` in `job.json` is `high` (`risk: { level: "high", reasons: [...] }`). Rule 3 in the autonomy rules escalates a `high` risk job at every level 1 to 5 (`high-risk`), and level 3 also approves only `low` or `medium`. I must not lower the stored risk, so the verdict is ESCALATE.
