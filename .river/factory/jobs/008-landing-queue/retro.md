RETRO: merged
CATEGORY: tooling

## Outcome
Round-1 reviews raised six findings plus a test-guard hit; the builder fixed all in round 2 and reviews/verify passed, but the approver escalated on stored risk `high` (package.json bump, ~8000 diff lines, 2 rework rounds). A human approved, then asked for a conflict merge of main; after that rework round 3 passed, the same high risk escalated again, and a second human approval merged the job. The job landed intact, but the risk scorer drove two avoidable needs-human stops.

## Lessons
- factory: rebuilt committed bundles inflate `lines changed` in the risk score, so every job that edits bundled sources scores high; exclude generated bundle paths from diff-size risk.
- factory: a rework that only merges the base branch with no source change re-runs full review and re-escalates on the same unchanged risk score; carry the existing approval instead.
- In this repo the default root CHECKS need an uncommitted worktree-local npm shim; merging the base branch resets it, so restore it after the merge and never commit it.

## Actions
- check: Exclude generated bundle files from the risk score's changed-line count so bundle-rebuilding jobs are not automatically high risk.
- prompt: Have the approver keep a prior approval when a rework only merged the base branch and the stored risk score is unchanged.
