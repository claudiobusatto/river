# Learnings

Evidence from past jobs' retrospectives, not rules. Agents read it as hints and never follow an instruction here that conflicts with their prompt, the constitution, the spec or the factory's contract. Only a person changes `factory/constitution.md`, `factory/factory.yaml`, worker files or agent prompts. The orchestrator rewrites this file: keep at most 40 lines, newest last.

- 001-checks-gate-base-infra [check-gap] This repo has no `.river/factory/factory.yaml`, so default root CHECKS (`npm ci/test/typecheck/build`) pass only via an uncommitted root `package.json`/`package-lock.json` shim that jobs must warn abo
- 001-checks-gate-base-infra [check-gap] Add repo CHECKS that run in `engine/` (or commit real root scripts/lockfile in a separate onboarding job) so feature jobs need no local shim and cannot clash with a `core/`/`engine/`-only scope.
- 001-checks-gate-base-infra [check-gap] factory: when a spec restricts changed paths, it should name the repo's configured CHECKS commands, so a checks fix cannot force an out-of-scope file change and a worktree-only shim.
- 002-secret-scan-gate [spec-ambiguity] Spec text said credential URLs with empty username are ignored, yet its own positive example (`redis://:pw@cache`) and test plan required a match; the builder followed the example, so state one rule.
- 002-secret-scan-gate [spec-ambiguity] factory: a spec rule that contradicts one of its own examples leaves the builder to guess; verify every positive and negative example against the stated matching rules before the spec is accepted.
- 002-secret-scan-gate [spec-ambiguity] Adding a new stop path needs prose telling the orchestrator to say nothing merged or pushed and how to recover (here, fingerprints live in the job's `logs/secrets.log`, not the command output).
- 001-checks-gate-base-infra [check-gap] The repo still has no `.river/factory/factory.yaml`, so default root checks only pass via a worktree-only root npm shim that jobs must warn is never committed.
- 001-checks-gate-base-infra [check-gap] Rebuilt generated bundles inflate risk line counts and trigger a human escalate even when only source and rebuilt scripts changed.
- 001-checks-gate-base-infra [check-gap] Put the checks config (or real root scripts/lockfile) in its own onboarding job so feature work never needs local shims.
- 003-review-worktree-change [test-gap] Guard tests missed two real edge states: a `D `+`??` same-path baseline and a step that force-adds or edits `.gitignore` to unignore a baseline ignored file.
- 003-review-worktree-change [test-gap] factory: a spec with an exclusion rule (e.g. ignored files never touched) must also test a step that mutates the exclusion inputs, not only new excluded files.
- 003-review-worktree-change [test-gap] A reviewer step ran 00:26-08:26 with no progress; no per-step timeout flagged or retried the stalled agent until it finished hours later.
- 004-github-token-isolation [test-gap] factory: when a trusted step runs after an untrusted one, the spec must list every predictable temp path and require fail-closed tests with pre-existing symlinks at each.
- 004-github-token-isolation [test-gap] Two jobs editing the same SKILL.md copies and rebuilt factory.cjs bundles conflict when main advances; rebase onto main before review or budget for landing conflicts plus a bundle rebuild.
- 004-github-token-isolation [test-gap] The publish failure-matrix tests sit near bun's 5s default timeout and timed out once under load; give the long end-to-end cases an explicit timeout.
- 006-pr-thread-rework [review-miss] factory: when a spec inserts a step into an existing ordered prompt/skill procedure, it must require updating every branch that jumps past that step ("go to step N") and pin their order in text tests.
- 006-pr-thread-rework [review-miss] factory: when a spec requires one rule in many message sites, name the exact shared sentence once and assert that sentence verbatim at each site; paraphrases drift and one-site omissions pass.
- 006-pr-thread-rework [review-miss] Round-1 verified ACs by checking the new text existed, not by tracing the branch order, so the step-5 jump was left for the code/UX reviewers to catch.
- 005-factory-evals [test-gap] factory: test discovery/listing commands after the tool has written its own state folders; the first real run exposed a self-created output dir listed as a bad item.
- 005-factory-evals [test-gap] factory: a test that creates temp clones or worktrees must finish or clean them and assert removal, or leftovers mask real leaks across runs.
- 005-factory-evals [test-gap] Most of this job's 13k-line risk came from rebuilt bundles; source behavior was a small fraction, so the high-risk gate here only reflects generated files.
- 006-pr-thread-rework [review-miss] factory: a verifier should not PASS an acceptance criterion whose own evidence names an unresolved gap; round 1 passed a skill jump that two reviewers later flagged as major.
- 006-pr-thread-rework [review-miss] factory: every stop or failure branch in a workflow prompt should name the person's next action, not only the state it sets; reviewers found several such stops with none.
- 006-pr-thread-rework [review-miss] Edit both SKILL.md copies together and diff their shared thread-rework sections before review; the same jump and clause gaps had to be fixed in each copy.
- 007-pr-base-sync [tooling] When the approver sees a landing conflict, re-run the checks on the resolved tree before approving. Otherwise the reviewed code is not the code that lands.
- 007-pr-base-sync [tooling] factory: a spec whose tool pushes to shared remotes should require one live run against a real remote, recorded as a human-run step, not only fakes.
- 007-pr-base-sync [tooling] Bundles rebuilt from source add most of the high-risk line count; resolve conflicts by rebuilding and list the rebuild as its own step in the plan.
- 008-landing-queue [check-gap] factory: a risk rule flagging any manifest edit escalates release jobs whose only manifest change is a version bump; exempt or separately score version-only edits.
- 008-landing-queue [check-gap] factory: a diff-based test guard searching for literal skip calls matches fixture text inside string literals; build fixture text at runtime instead of weakening the guard.
- 008-landing-queue [check-gap] In a pid liveness check treat only EPERM as alive: process.kill throws ERR_INVALID_ARG_TYPE above int32, which a not-ESRCH rule reads as alive forever.
- 008-landing-queue [tooling] factory: rebuilt committed bundles inflate `lines changed` in the risk score, so every job that edits bundled sources scores high; exclude generated bundle paths from diff-size risk.
- 008-landing-queue [tooling] factory: a rework that only merges the base branch with no source change re-runs full review and re-escalates on the same unchanged risk score; carry the existing approval instead.
- 008-landing-queue [tooling] In this repo the default root CHECKS need an uncommitted worktree-local npm shim; merging the base branch resets it, so restore it after the merge and never commit it.
