ESCALATE
Stored risk is high (4708 lines changed, 1 rework round, 1 test file changed), so a person must review before landing even though all round-2 reviews and checks pass.

## For you
why: The thread-rework feature is implemented and verified — all round-2 reviews and default checks pass — but the job needs a human look because of its size. Review engine/src/prthreads.ts and engine/test/prthreads.test.ts, the identical thread-rework sections in both core/*/skills/factory/SKILL.md copies, and the large rebuilt core/*/skills/factory/scripts/factory.cjs bundles.
risk: high
autonomy: 3
rule: high-risk: stored risk is high (4708 lines changed, 1 rework round, 1 test file changed); high risk escalates at every level 1 to 5
risk reasons: 4708 lines changed; 1 rework round; 1 test file changed
checks:
- Verify both rebuilt core/*/skills/factory/scripts/factory.cjs bundles match engine/src/prthreads.ts and engine/scripts/factory-cli.ts (rerun `cd engine && npm run build` and confirm no diff).
- Read engine/src/prthreads.ts for write-access filtering, untrusted thread-text handling, symlink refusal, and reply-only addPullRequestReviewThreadReply mutation.
- Confirm both SKILL.md copies have identical `## Pull request thread rework` and `## Open a pull request` sections and never resolve/dismiss a thread.
- Confirm the uncommitted root package.json/package-lock.json worktree shim is not in the branch diff and only core/ and engine/ files changed.
results:
- npm ci: pass
- npm test: pass
- npm run typecheck: pass
- npm run build: pass
- cd engine && bun test test/prthreads.test.ts: pass
- AC-1: met
- AC-2: met
- AC-3: met
- AC-4: met
- AC-5: met
- AC-6: met
- AC-7: met
- AC-8: met

## Why
I read the spec, build.md, both rounds' reviews and verify reports. Round 2 has VERDICT: PASS from code, security, ui and ux reviewers, and round-2/verify.md is PASS with no UNKNOWN rows and every AC-1..AC-8 marked PASS (all rows treated as evidence, none as UNKNOWN). The ui review has no `not taken:` screenshot line.

Diff `git diff --name-only main...factory/006-pr-thread-rework` touches only 8 files under `core/` and `engine/`: both SKILL.md copies, core/opencode/commands/factory.md, both rebuilt factory.cjs bundles, engine/src/prthreads.ts, engine/scripts/factory-cli.ts and engine/test/prthreads.test.ts. No protected path (`.claude/`, `.opencode/`, `factory/*`, `.river/factory/*`, CI config) and no `alwaysEscalate` glob (the configured list is empty) is matched.

CHECKS (repo has no `checks` key in `.river/factory/factory.yaml`, so the factory default root list was used) run in the worktree on the host, in order: `npm ci` pass, `npm test` pass (23 pass, 0 fail, exit 0), `npm run typecheck` pass (exit 0), `npm run build` pass (exit 0) and left the committed bundles unchanged. I also ran `cd engine && bun test test/prthreads.test.ts`: 22 pass, 0 fail (552 expect calls).

Rule order: no protected path, no alwaysEscalate match, then the stored risk from job.json is `{ level: "high", reasons: ["4708 lines changed", "1 rework round", "1 test file changed"] }`. A `high` risk escalates at every autonomy level 1 to 5 with rule `high-risk`, and I did not lower it. Autonomy was read from the repo-root settings command output as level 3 with empty alwaysEscalate.

Acceptance criteria checked (all met, matching build.md's 8 `## Acceptance evidence` rows and round-2 verify):
- AC-1: met — both skill copies and the OpenCode command expose `/factory rework <job-id> --threads` only for pr-open jobs with `prNumber` and `build.md`; reports `path:line` and all counts including excluded non-writer comments; stops with no `next`, round, agent, audit line or push when `counts.selected` is 0. Verified by test/prthreads.test.ts.
- AC-2: met — `pr-threads` paginates threads/comments via `gh api graphql`, accepts only unresolved human-started write/admin threads, handles bots/deleted/missing/invalid authors and permission outcomes, counts exclusions, uses current/original/null line, sorts deterministically, and never writes or prints excluded bodies.
- AC-3: met — factory reply marker `<!-- factory:thread-reply` skips an already-replied thread, a later writer comment reopens it, a non-writer comment after a reply is excluded without reopening, and each run writes a fresh opaque pass token.
- AC-4: met — `threads.md` and `threads.json` carry the untrusted-data notice first; stdout/JSON summaries omit bodies; every thread-rework agent message in both SKILL.md copies carries the full two-clause untrusted-data rule; no thread text enters shell argv or paths.
- AC-5: met — thread rework follows the normal rework loop; builder writes one `- <id>: <reply>` line per selected thread in `## Thread responses`; `pr-replies` validates uniqueness/format/length/control/marker without echoing replies, writes `thread-replies.json`, and skill stops at `needs-human` with `thread responses: <first problem>` before any push.
- AC-6: met — after push and OPEN check, `pr-reply` posts exactly one reply per pending thread via `addPullRequestReviewThreadReply` with the pass marker, detects an existing pass marker idempotently, no-ops when complete, never calls resolve mutations, reports safe errors and keeps pending entries for a later-retry; skill carries the exact failure note and approve-again retry without force-push.
- AC-7: met — bad args, job ids, stages, job files, symlinked targets, closed/missing PRs, malformed GraphQL/permission responses and failed `gh` lookups exit 1 with empty stdout, safe stderr and no writes/mutations; `engine/scripts/factory-cli.ts` has no `child_process` usage.
- AC-8: met — both SKILL.md copies share the thread-rework/open-PR text, `## Files`/commands list new files/commands, both committed `factory.cjs` bundles are byte-identical after rebuild, only `core/` and `engine/` changed, and engine and root tests/checks pass.
