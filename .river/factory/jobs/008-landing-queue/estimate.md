ESTIMATE: 1830
Two new engine modules with a CLI verb and git/ps analysis, transitions in two stage plans, two large skill rewrites with resume paths, reviewer and contract text, docs, and end-to-end tests in temp git repos with the built bundle, all by hand, with debugging time for the git-version-dependent parts.

## Breakdown
- Pure landing rules (turn order, owner and liveness decisions, turn end) with unit tests: 240
- landingrun.ts (git, ps, atomic marker, symlink-safe .landing files) and the thin CLI verbs: 300
- inspect and diff: approved-commit, clean-merge, remerge, protected-path and test-guard analysis, with temp-repo tests: 360
- Stage transitions for land:merge, land:resolve and land:review in both plans, with the table and fact-matrix tests: 240
- Both SKILL.md copies: landing queue section, rewiring of step 8, merge, PR, approve, resume and the reasons table: 300
- Reviewer files, contract.ts and contractrules.ts, FOUNDATIONS, CHANGELOG, README, version bump: 90
- End-to-end tests with the built bundle, bundle rebuild, checks and fixing what they find: 300
