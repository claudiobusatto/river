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
