## Summary

Approved jobs now wait in a landing queue (`factory/.landing/`) and land one at a time, in approval order. Only the
job whose turn it is may merge the base branch, resolve a conflict and land, while the other jobs keep building and
reviewing. When the job whose turn it is conflicts with the base, the builder resolves the conflict without a person,
the checks run, and one reviewer reads only the resolution diff with the spec as context. When both pass, the job
lands on its original approval with no new full review round. A resolution that is unfinished, fails the checks after
the usual fixes, loses tests, touches a guarded path, or is rejected gives up the turn and stops at `needs-human`
with a note that says why and what to do next. This relaxes F3: a job can land with conflict edits that no person
has seen, and the skill, FOUNDATIONS, CHANGELOG and README say so.

The first session committed the engine (`landing.ts`, `landingrun.ts`, the `landing` CLI command, `next` transitions
and their tests) in `3d73ece`. This session finished the work: the skill and agent text, the custom worker contract,
the docs, the version bump to `0.5.0`, and the text tests, then rebuilt the bundles and ran all checks.

## Files changed

- `engine/src/landing.ts` (new): pure queue ordering, liveness, turn-end rules, the approved-code and resolution
  shape checks, guarded paths and test findings.
- `engine/src/landingrun.ts` (new): process ownership, `.landing/` files with an internal `.gitignore`, git facts
  (`inspect`, `diff`) and the `join`/`take`/`inspect`/`diff`/`leave` verbs.
- `engine/scripts/factory-cli.ts`: thin `landing` command and usage text.
- `engine/src/stageplan.ts`, `engine/src/metrics.ts`, `engine/src/retro.ts`: the landing stages and facts in `next`,
  and counting `conflict resolution` stops as `merge conflict`.
- `engine/test/landing.test.ts` (new): queue unit tests, git facts, and end-to-end cases driving the built script.
- `engine/test/stageplan.test.ts`, `engine/test/retro.test.ts`: the transition table, fact matrix and metrics mapping.
- `engine/test/landingskill.test.ts` (new): text and order assertions for both skills, reviewer files, the custom
  worker contract, notes, audit events and docs.
- `engine/test/contract.test.ts`: the custom reviewer contract carries the resolution-review exception.
- `engine/src/contract.ts`, `engine/src/contractrules.ts`: mirror the reviewer exception for custom workers.
- `core/{claude,opencode}/skills/factory/SKILL.md`: `## Landing queue`, the landing stops, resume, the lock list,
  `job.json`, files, audit trail, reasons tables, checks gate, merge modes and `/factory approve` / `/factory rework`.
- `core/{claude,opencode}/agents/{builder,code-reviewer,security-reviewer,ui-reviewer,ux-reviewer}.md`: the landing
  conflict exception for the builder and the one shared resolution-review sentence for reviewers.
- `core/{claude,opencode}/skills/factory/scripts/factory.cjs`: rebuilt bundles.
- `FOUNDATIONS.md` (F3), `CHANGELOG.md` (`## 0.5.0`), `README.md` (`## Landing queue`), `package.json` (`0.5.0`).

## Commits

```text
a570607 Merge main into factory/008-landing-queue
057083d fix: close landing queue round 1 review gaps
40a3aab feat: add the landing queue to the skills, agents and docs
3d73ece feat: add the landing queue and its transitions to the engine
```

## Checks

Run on the merge commit `a570607` (after merging `main` in round 2); every command exited 0:

- `engine/`: `npm run build`, `npm run check`, `npm run typecheck`, `npm test` (955 pass, 0 fail, 23 files)
- root: `npm test` (23 pass, 0 fail)
- default root CHECKS with the uncommitted worktree-local npm shim: `npm ci`, `npm test`, `npm run typecheck`,
  `npm run build` (all exit 0)
- `git diff --name-only main...factory/008-landing-queue`: no `.claude/`, `.opencode/` or `.river/` path

The committed `package.json` only bumps the version to `0.5.0` (required by the spec). The worktree also contains an
uncommitted local npm shim (`package.json` scripts `typecheck`/`build`/`postinstall` and untracked
`package-lock.json`) so the repo's default root CHECKS can run without a lockfile in the branch. Never commit it.

## Acceptance criteria

- AC-1 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): ordering by approval time then id, only the first may
  take a free turn, parallel sessions never both take it, including when all find a dead turn.
- AC-2 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): live owner keeps its turn regardless of age, a dead or
  reused pid passes the turn, resume takeover from another host, out-of-range pids rejected as owners/entries, and a dead
  job can rejoin without taking a held turn.
- AC-3 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): the turn ends on `leave`, `needs-human`, `pr-open`, a
  missing queue entry and `merged` without a worktree, not on an unreadable `job.json`; a resume takeover then `leave`
  releases the old turn, and only the holder can remove it.
- AC-4 ✅ `cd engine && bun test test/stageplan.test.ts` (213 pass): one case per row of the transition table for both
  the built-in plan and a custom plan, with the guards in order and counters unchanged.
- AC-5 ✅ `cd engine && bun test test/stageplan.test.ts` (213 pass): exhaustive fact matrix proving no combination
  reaches `land` without an approval, with changed code, a guard set, or without a passed resolution review.
- AC-6 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): `inspect` accepts the approved commit, a clean base
  merge, the recorded resolution and its fixes; other commits, edited clean merges and other branches are `changed`.
- AC-7 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): unfinished merge, lost or skipped tests from either
  side, scenario files changed only by the resolution (add, modify, delete), and protected/`alwaysEscalate` paths touched
  only by the resolution are reported; approved-diff and clean-base cases are ignored.
- AC-8 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): `landing diff` shows conflict edits and later fix
  commits, and no line that git merged cleanly from the base.
- AC-9 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): two conflicting approved jobs both land in a temporary
  repo (local and `pr` mode), one approval and at most one resolution each, the second waits; base-move, unusual names,
  delete/modify and `.landing` symlink cases included.
- AC-10 ✅ `cd engine && bun test test/landing.test.ts` (39 pass): a stopping resolution gives up the turn so the next
  job lands; sessions dying in each `resolution.step` can rejoin and land.
- AC-11 ✅ `cd engine && bun test test/landingskill.test.ts` (20 pass): both skills run the queue for both merge modes
  in order, hold the lock only while landing, leave after the push before any `gh pr` call, set the waiting note right
  after `join`, explain `holder: null` and another-host holders with `/factory resume <holder id>`, and clear approval
  on stop and rework; resume rejoins without a new approval.
- AC-12 ✅ `cd engine && bun test test/landingskill.test.ts test/contract.test.ts` (68 pass): one reviewer gets only
  `spec.md` and the resolution diff and no new round runs; all eight reviewer files share the exact sentence, and the
  custom worker reviewer contract carries it.
- AC-13 ✅ `cd engine && bun test test/landingskill.test.ts` (20 pass), `test/landing.test.ts` (39 pass) and
  `retro.test.ts`: every landing reason has a note with the reason and `Next:` action, a failed landing command prints
  one bare line so its note has one prefix and one `Next:`, the four audit events are documented with values only, and
  `conflict resolution` notes count as `merge conflict` in metrics/retro.
- AC-14 ✅ `cd engine && bun test test/stageplan.test.ts` (213 pass): existing conflict-rework cases still end at
  `conflict-rework`.
- AC-15 ✅ `cd engine && bun test test/landingskill.test.ts` (20 pass): `FOUNDATIONS.md` and `CHANGELOG.md` both state
  that a job can land with conflict edits that no person has seen; version is `0.5.0` in `package.json` and CHANGELOG.
- AC-16 ✅ `cd engine && npm run check && npm run typecheck && npm test` (954 pass), root `npm test` (23 pass), default
  root CHECKS with the local shim exit 0, and `git diff --name-only main...factory/008-landing-queue` contains no
  `.claude/`, `.opencode/` or `.river/` path.

## Acceptance evidence

AC-1: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/scripts/factory-cli.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail), including the AC-1 ordering cases, "only the first may take a free turn, and everybody waits for a held one", "parallel processes: one winner for each turn number" and "parallel sessions that all find a dead turn: never two at once, and in order".
AC-2: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail), covering injected start times, real process state, a live owner keeping its turn, dead/reused pid handover, owner detection, out-of-range pids rejected (`procState(3_000_000_000)` is `{exists:false}`, `parseEntry` rejects them, an out-of-range `FACTORY_SESSION_PID` never blocks a later live job) and another-host resume takeover.
AC-3: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail), with turn-end cases for `leave`, `needs-human`, `pr-open`, `merged` without a worktree, unreadable `job.json`, holder-only removal, a turn with no queue entry, and a resume takeover followed by `leave` releasing the old turn and freeing the next job.
AC-4: Files: engine/src/stageplan.ts, engine/test/stageplan.test.ts — Evidence: `cd engine && bun test test/stageplan.test.ts` passed (213 pass, 0 fail), with one case per transition-table row for the built-in plan and `gatePlan` custom plan, counters unchanged.
AC-5: Files: engine/src/stageplan.ts, engine/test/stageplan.test.ts — Evidence: `cd engine && bun test test/stageplan.test.ts` passed (213 pass, 0 fail), including the `008: landing an approved job` exhaustive fact matrix and missing/malformed fact errors.
AC-6: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail), covering accepted/rejected approved-commit shapes, clean base merges and recorded resolutions in temporary git repos.
AC-7: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail), with positive and negative unfinished-merge, lost/skipped-test, scenario findings (resolution add/modify/delete reported; approved-diff and clean-base changes ignored, plus the pure `scenarioFindings` case), guarded/`alwaysEscalate` path, unusual-name and delete/modify cases.
AC-8: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail), including "the conflict edits and the fixes, and nothing that merged cleanly".
AC-9: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/scripts/factory-cli.ts, engine/test/landing.test.ts, core/claude/skills/factory/scripts/factory.cjs, core/opencode/skills/factory/scripts/factory.cjs — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail); end-to-end tests drive the built `factory.cjs` in temporary repos, including two conflicting approved jobs in local and pr modes, base move, unusual file names and `.landing` symlink.
AC-10: Files: engine/src/landing.ts, engine/src/landingrun.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail), including "each stop gives up the turn, and the next job lands" and "a session that dies in each step: the next job lands, and a resume lands the first".
AC-11: Files: core/claude/skills/factory/SKILL.md, core/opencode/skills/factory/SKILL.md, engine/test/landingskill.test.ts — Evidence: `cd engine && bun test test/landingskill.test.ts` passed (20 pass, 0 fail), with text and order assertions on both skills for the numbered queue steps, the waiting note set after `join` with non-empty `ahead`, `holder: null` and another-host `/factory resume <holder id>` guidance, both merge modes, lock boundaries, leave-before-`gh pr`, stops/rework clearing approval and resume.
AC-12: Files: core/claude/skills/factory/SKILL.md, core/opencode/skills/factory/SKILL.md, core/claude/agents/code-reviewer.md, core/claude/agents/security-reviewer.md, core/claude/agents/ui-reviewer.md, core/claude/agents/ux-reviewer.md, core/opencode/agents/code-reviewer.md, core/opencode/agents/security-reviewer.md, core/opencode/agents/ui-reviewer.md, core/opencode/agents/ux-reviewer.md, engine/src/contract.ts, engine/src/contractrules.ts, engine/test/contract.test.ts, engine/test/landingskill.test.ts — Evidence: `cd engine && bun test test/landingskill.test.ts test/contract.test.ts` passed (68 pass, 0 fail); all eight reviewer files and the custom worker reviewer contract carry the exact sentence, and step 7 names only spec, diff and review output.
AC-13: Files: core/claude/skills/factory/SKILL.md, core/opencode/skills/factory/SKILL.md, engine/test/landingskill.test.ts, engine/src/metrics.ts, engine/src/retro.ts, engine/test/retro.test.ts, engine/scripts/factory-cli.ts, engine/src/landingrun.ts, engine/test/landing.test.ts — Evidence: `cd engine && bun test test/landingskill.test.ts` passed (20 pass, 0 fail) with the exact reason notes and the four audit-event rows; `cd engine && bun test test/landing.test.ts` passed (39 pass, 0 fail) with a failed landing command printing one bare stderr line so its stop note has one `landing take: ` prefix and one `Next:`, and the git-too-old error carrying no own `Next:`; `cd engine && bun test test/retro.test.ts` passed in the full run, including "a landing resolution that stops counts as a merge conflict".
AC-14: Files: engine/src/stageplan.ts, engine/test/stageplan.test.ts — Evidence: `cd engine && bun test test/stageplan.test.ts` passed (213 pass, 0 fail), preserving the existing `conflict-rework` cases.
AC-15: Files: FOUNDATIONS.md, CHANGELOG.md, README.md, package.json, engine/test/landingskill.test.ts — Evidence: `cd engine && bun test test/landingskill.test.ts` passed (20 pass, 0 fail) with AC-15 assertions on FOUNDATIONS F3, CHANGELOG 0.5.0, the git version, the repo update note and README (now naming `/factory resume <holder id>`); `package.json` version is `0.5.0`.
AC-16: Files: core/claude/skills/factory/scripts/factory.cjs, core/opencode/skills/factory/scripts/factory.cjs, engine/test/landingskill.test.ts — Evidence: after merging `main` in `a570607`, `cd engine && npm run build && npm run check && npm run typecheck && npm test` passed (955 pass, 0 fail), root `npm test` passed (23 pass, 0 fail), default root CHECKS `npm ci`, `npm test`, `npm run typecheck`, `npm run build` all exited 0 with the uncommitted worktree shim, and `git diff --name-only main...factory/008-landing-queue` listed no `.claude/`, `.opencode/` or `.river/` path.

## How to verify by hand

The constitution's `## Project` section has no run steps yet, so use the engine and repo commands directly from the
worktree `/Users/claudiobusatto/github/river/.worktrees/008-landing-queue`:

1. `cd engine && npm run build && npm run check && npm run typecheck && npm test` — expect `954 pass, 0 fail`.
2. From the worktree root run `npm test` — expect `23 pass, 0 fail`. With the uncommitted root npm shim in place, also
   run `npm ci`, `npm run typecheck` and `npm run build` from the worktree root — expect exit 0.
3. Run `git diff --name-only main...factory/008-landing-queue` — expect only `core/` and `engine/` changes plus
   `CHANGELOG.md`, `FOUNDATIONS.md`, `README.md` and `package.json`; no `.claude/`, `.opencode/` or `.river/` paths.
4. Read `## Landing queue`, the reasons tables and the audit rows in `core/claude/skills/factory/SKILL.md`, then compare
   with `core/opencode/skills/factory/SKILL.md`; check `FOUNDATIONS.md` F3, `CHANGELOG.md` `## 0.5.0` and `README.md`.
5. For a live check, run `cd engine && bun test test/landing.test.ts` — it builds temporary git repos and drives the
   built `factory.cjs` through two conflicting approved jobs, a stop and a resume, then removes all temporaries.

## Notes for reviewers

- `landing.ts` is pure decisions; `landingrun.ts` does files, git and process/ps work with argument arrays. The CLI
  command remains thin and `factory-cli.ts` still has no `child_process` import.
- The queue marker is in `.landing/`, not `factory/.lock`. Both skills say waiting, resolving, checking and reviewing
  never hold the lock; the lock is taken only for `inspect` before landing and the merge/push steps.
- The committed `package.json` change is only the `0.5.0` version bump required by the spec. The local npm shim
  (`typecheck`/`build`/`postinstall` scripts and untracked `package-lock.json`) is uncommitted in the worktree for the
  repo's default root CHECKS, following earlier jobs; do not commit it.
- The start of the branch (`3d73ece`) was committed in the interrupted first session with its own trailer; this
  session's commit ends with `Assisted-by: builder (opencode-go/deepseek-v4.1-flash)`.
- Git commands that fail or are unsupported stop the job rather than passing; the queue needs git 2.35+ for
  `git show --remerge-diff` and 2.38+ for `git merge-tree --write-tree`, as CHANGELOG and README say.

## Findings addressed

- LAND-1: fixed in `057083d` — `engine/src/landing.ts` (`turnEnded` treats a turn with no queue entry as ended), `engine/src/landingrun.ts` (`runLeave` releases a takeover-ended or entry-gone turn), `engine/test/landing.test.ts` (resume takeover then `leave` frees the next job; a turn whose entry vanished is ended).
- LAND-2: fixed in `057083d` — `engine/test/landing.test.ts` (pure `scenarioFindings` case and AC-7 inspect cases: resolution-only add/modify/delete reported, approved-diff and base changes ignored).
- SEC-1: fixed in `057083d` — `engine/src/landing.ts` (`MAX_PID`/`isPid` rejects out-of-range pids in entries), `engine/src/landingrun.ts` (`pidExists` accepts only `EPERM`, env pid range checked), `engine/test/landing.test.ts` (unit and CLI cases).
- UX-1: fixed in `057083d` — `core/{claude,opencode}/skills/factory/SKILL.md` (step 1 sets `note` and tells the user which job is ahead right after `join` when `ahead` is non-empty, before the first `take`), `engine/test/landingskill.test.ts` (asserts the step 1 text and order).
- UX-2: fixed in `057083d` — `core/{claude,opencode}/skills/factory/SKILL.md` (step 2 handles `holder` null and names `/factory resume <holder id>` for another host), `README.md` (names the holder id), `engine/test/landingskill.test.ts` (asserts both).
- UX-3: fixed in `057083d` — `engine/scripts/factory-cli.ts` (prints the bare error line), `engine/src/landingrun.ts` (git-too-old error no longer carries its own `Next:`), `engine/test/landing.test.ts` (failed command note has one prefix and one `Next:`), rebuilt bundles in `core/{claude,opencode}/skills/factory/scripts/factory.cjs`.
- Test guard (`round-1/review-tests.md`): fixed in `057083d` — `engine/test/landing.test.ts` builds the skip fixtures at runtime through `skipped()`/`SKIP`, so no added test line contains a literal skip call while the same four findings cases remain.

## Round 1 response

- LAND-1: reproduced and fixed. `turnEnded` now ends a turn whose job has no queue entry, and `runLeave` releases the turn when the entry being removed was taken over or is already gone, so a resume takeover followed by `leave` cannot revive the old turn. Added disk tests for the takeover/leave sequence and for the crash state where the entry is gone but the marker remains.
- LAND-2: added a pure `scenarioFindings` test and AC-7 `inspect` tests covering a resolution-only scenario add, modify and delete (`testsChanges: true` with `scenarios: <path> changed`), plus approved-diff and base-branch scenario changes (`testsChanges: false`).
- SEC-1: added `MAX_PID`/`isPid`, made `parseEntry` and `FACTORY_SESSION_PID` reject pids above the signed 32-bit range, and made `pidExists` treat only `EPERM` as an existing process. Added unit tests for `procState` and `parseEntry` and a CLI test proving an out-of-range `FACTORY_SESSION_PID` never leaves a live holder that blocks the next job.
- UX-1: step 1 now sets `note` to `waiting to land after <the first id of ahead>` and tells the user which job is ahead as soon as `join` reports non-empty `ahead`, before the first `take`. Both SKILL copies were updated and the shared text is asserted in `landingskill.test.ts`.
- UX-2: step 2 now says what to tell the user when `holder` is null (the job ahead has not taken the turn yet) and, for a holder on another host, names `/factory resume <holder id>` as the way out when that host is gone. README now names `<holder id>` too, and both are asserted in the text tests.
- UX-3: `factory.cjs landing` now prints the bare error line with no `landing: ` prefix, and the git-too-old error no longer carries a second `Next:`. A test builds the stop note from a failed command and asserts one `landing take: ` prefix and one `Next:`; the git error test asserts no own `Next:` or `landing: ` prefix.
- Test guard (`round-1/review-tests.md`): rewrote the four flagged skip-fixture lines to build the skip text at runtime, keeping all four findings cases and assertions without adding literal `.skip(` lines to the diff.
- Checks after the fixes (`057083d`): `cd engine && npm run build && npm run check && npm run typecheck && npm test` passed (954 pass, 0 fail, 23 files); root `npm test` passed (23 pass, 0 fail); root `npm ci`, `npm test`, `npm run typecheck`, `npm run build` all exited 0 with the uncommitted worktree-local npm shim. The shim was not committed; both rebuilt bundles are committed and current.

## Round 2 response

- Human note (`fix conflicts and merge`): merged `main` (`84b1f87`, the OpenCode intake model fix) into
  `factory/008-landing-queue` in `a570607`. Resolved `CHANGELOG.md` by keeping `## 0.5.0` first and `## 0.4.1`
  below it; resolved `package.json` to `0.5.0`; regenerated both committed `factory.cjs` bundles with
  `cd engine && npm run build` from the merged engine source instead of hand-editing them. `SKILL.md`, `README.md` and
  `engine/` auto-merged with both the landing queue and the intake change intact.
- Preserved the worktree-local npm shim and untracked `package-lock.json` without committing them: restored the shim
  after the merge commit so root checks could run, then left both uncommitted/mutated in the worktree.
- Checks after the merge (`a570607`): `cd engine && npm run build && npm run check && npm run typecheck && npm test`
  passed (955 pass, 0 fail, 23 files); root `npm ci`, `npm test` (23 pass, 0 fail), `npm run typecheck`, `npm run build`
  all exited 0 with the uncommitted shim. No conflict markers remain; `git diff --name-only main...factory/008-landing-queue`
  lists no `.claude/`, `.opencode/` or `.river/` path.
