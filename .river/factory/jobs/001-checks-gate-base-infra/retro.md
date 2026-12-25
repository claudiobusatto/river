RETRO: merged
CATEGORY: check-gap

## Outcome
Merged after human approval (risk high, 1038 lines, 1 rework, 1 check fix, 1 verifier failure). Round 1 failed AC-10 because the default root CHECKS (`npm ci/test/typecheck/build`) forced the builder to add root `package.json`/`package-lock.json` files outside the `core/`/`engine/` scope; it reverted them in round 2 but left an uncommitted root shim in the worktree. Reviews passed and the human merged without committing the shim.

## Lessons
- The repo still has no `.river/factory/factory.yaml`, so default root checks only pass via a worktree-only root npm shim that jobs must warn is never committed.
- Rebuilt generated bundles inflate risk line counts and trigger a human escalate even when only source and rebuilt scripts changed.
- Put the checks config (or real root scripts/lockfile) in its own onboarding job so feature work never needs local shims.

## Actions
- check: add `.river/factory/factory.yaml` CHECKS that run inside `engine/`, and verify a fresh worktree passes with no root shim.
- backlog: commit real root package scripts/lockfile and the repo factory config in a separate onboarding job.
