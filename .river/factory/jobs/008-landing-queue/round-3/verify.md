VERDICT: PASS
All 16 acceptance criteria re-proved independently in the worktree; targeted tests, full engine/root suites, bundle check and diff scope all pass.

AC-1: PASS — `cd engine && bun test test/landing.test.ts` (39 pass, 0 fail): AC-1 ordering cases (approval time then id, only first takes free turn) and multi-process race cases, including parallel sessions all finding a dead turn.
AC-2: PASS — `cd engine && bun test test/landing.test.ts` (39 pass): liveness cases with real `sleep` child processes and injected start times, dead/reused pid handover, live old owner kept, another-host takeover, out-of-range pids, dead job rejoining without taking a held turn.
AC-3: PASS — `cd engine && bun test test/landing.test.ts` (39 pass): turn ends on `leave`, `needs-human`, `pr-open`, `merged` with worktree gone, unreadable/missing `job.json` does not end it, only holder can remove.
AC-4: PASS — `cd engine && bun test test/stageplan.test.ts` (213 pass, 0 fail): one case per transition-table row for built-in and custom plans, guards in order, round/rework counters unchanged.
AC-5: PASS — `cd engine && bun test test/stageplan.test.ts` (213 pass): exhaustive fact matrix over three landing stages and all fact combinations for both plans; no combination reaches `land` without approval, with changed code, a guard set, or without a passed resolution review.
AC-6: PASS — `cd engine && bun test test/landing.test.ts` (39 pass): temporary-git-repo cases accept approved commit, clean base merge (also after main moves), recorded resolution and fixes; reject edited clean merge, extra commit, amended commit, merge of another branch, bad shape.
AC-7: PASS — `cd engine && bun test test/landing.test.ts` (39 pass): positive/negative cases for unfinished merge, lost/skipped tests from either side, scenario changes, protected/`alwaysEscalate` path, approved-diff and clean-base changes ignored, unusual names, delete/modify.
AC-8: PASS — `cd engine && bun test test/landing.test.ts` (39 pass): diff case shows conflict edits and later fix commits with merge then fix ordering, and omits lines git merged cleanly.
AC-9: PASS — `cd engine && bun test test/landing.test.ts` (39 pass): end-to-end temporary-repo cases driving built `factory.cjs` with two conflicting approved jobs (local and pr mode), one approval and at most one resolution each, second waits until first lands.
AC-10: PASS — `cd engine && bun test test/landing.test.ts` (39 pass): stop cases give up the turn so next job lands; death in each `resolution.step` lets next job land and a rejoined session lands the first.
AC-11: PASS — `cd engine && bun test test/landingskill.test.ts` (20 pass, 0 fail): order/text assertions on both SKILL.md files for queue steps, lock boundaries, both merge modes, leave after push and before `gh pr`, stops/rework clearing approval, resume.
AC-12: PASS — `cd engine && bun test test/landingskill.test.ts test/contract.test.ts` (92 pass across 3 files incl. retro; 0 fail): one reviewer with only spec and resolution diff, shared sentence verbatim in all eight reviewer files, custom worker contract carries it.
AC-13: PASS — `cd engine && bun test test/landingskill.test.ts` passed (20) asserting exact reason notes and four audit event rows with values only; `bun test test/retro.test.ts` in combined run passed; landing test covers failed-command bare stderr note; metrics/retro map `conflict resolution` to `merge conflict`.
AC-14: PASS — `cd engine && bun test test/stageplan.test.ts` (213 pass): existing conflict-rework cases remain and `git diff main...factory/008-landing-queue -- engine/test/stageplan.test.ts` shows no removed lines.
AC-15: PASS — `cd engine && bun test test/landingskill.test.ts` (20 pass): FOUNDATIONS F3 and CHANGELOG 0.5.0 state the relaxed rule; `package.json` version read as 0.5.0; README has queue section; git diff confirms wording in FOUNDATIONS/CHANGELOG.
AC-16: PASS — `cd engine && npm run check && npm run typecheck && npm test` (955 pass, 0 fail, 23 files), root `npm test` (23 pass, 0 fail), `git diff --name-only main...factory/008-landing-queue` contains no `.claude/`, `.opencode/` or `.river/` path; `npm run check` confirms both committed bundles current.

## Gaps
None
