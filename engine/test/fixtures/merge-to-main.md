## Merge to main

Run these steps from the repo root, with `main` checked out. Take the lock (`mkdir factory/.lock`) before step 1
and hold it through step 6, including the release. Run `rmdir factory/.lock` when the steps end, also when one
stops the merge (a conflict, a failing check, a failed release).

1. `git -C .worktrees/<id> merge --no-edit -m "Merge branch 'main' into factory/<id>" -m "Assisted-by: orchestrator (<model>)" main`. This brings the branch up to date.
   If the merge conflicts, first store the output of `git -C .worktrees/<id> diff --name-only --diff-filter=U` (the
   conflicting paths, repo-relative, one per line) in the job as `"conflicts": [<paths>]`. Then run
   `git -C .worktrees/<id> merge --abort`, set stage `needs-human` with note "merge conflict" and stop.
2. In the worktree, run CHECKS (see `## Checks`) in order. If any of them fails, set stage `needs-human` with the failure as the note, and stop.
   With container isolation, steps 1 and 2 follow `## Container isolation`.
3. `git merge --no-ff factory/<id> -m "<conventional title> (factory <id>)" -m "Assisted-by: orchestrator (<model>)"`. For example: `feat: show review findings inline (factory 004-inline-findings)`.
4. Before setting the stage, run `retro-due '<id>' 'merged'` (see `## Retrospective`). Set stage `merged` and `mergedAt` to the current UTC time. Append the `merged` line by `orchestrator` to
   `audit.jsonl` (see "Audit trail"; nothing is appended after this commit). When `retro-due` answered due, run the `merged` retrospective now: spawn `retro` (one respawn at most), run `learn`, write `job.json` `retro` with `merged` in `stages`, and append the `retro` `step` audit line, the last line before the record commit. Run scoring as `## Scoring` says,
   after the retro when it ran and before the record commit; scoring appends no audit line, never edits `retro.md`,
   `learnings.md` or the backlog, and the `git add factory/jobs/<id>` below stages `scores/` with the job folder.
   Then commit the job record:
   `git add factory/backlog.md factory/jobs/<id> && git add -u factory/jobs && git add <learnings path> && git commit -m "chore(factory): record <id>" -m "Assisted-by: orchestrator (<model>)"`.
   Stage the configured learnings path when it exists, so `retro.md` and `learnings.md` land with this commit.
   `git add -u factory/jobs` stages only files git already tracks: an earlier merged job's `job.json` that its release
   step changed. Other running jobs' `job.json` files are still untracked, so they are not committed.
5. Release: only when the repo root's `package.json` has a `scripts.release` entry. Otherwise skip the release,
   leave `version` unset, and go on to step 6.
   Run `FACTORY_ASSISTED_BY="orchestrator (<model>)" npm run release -- "<the merge title from step 3>"` from the
   repo root (`<model>` as in "Commit trailers"). It bumps the version
   (feat → minor, breaking → major, anything else → patch), commits `chore(release): v<version>`, tags
   `v<version>` and builds the `.vsix`. Store the version in the job as `"version": "<version>"`. If it fails,
   keep stage `merged`, set `note` to `release failed: <reason>. Next: <the "next step:" line the script printed>`,
   and still clean up the worktree. The README "Releases" note lists the recovery for each failure point.
   The `version` or `note` edit to the job's `job.json` stays uncommitted on `main` until the next job's record
   commit (its `git add -u factory/jobs`). That is expected, but it means a manual rerun of `npm run release`
   needs that `factory/jobs/<id>/job.json` committed or stashed first.
6. `git worktree remove .worktrees/<id>`, then `git branch -d factory/<id>`. Do not push.

