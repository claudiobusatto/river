# Land approved jobs one at a time, and keep the approval when a merge conflict is resolved

Approved jobs take turns to land; the job whose turn it is resolves its own merge conflict, has that resolution checked and reviewed, and lands on the approval it already has.

## Request

> Land approved jobs one at a time, and keep the approval when a merge conflict is resolved
>   - Today a conflict sends an approved job to needs-human. A person starts the rework, a full review round runs, and the engine always asks the person again (`conflict-rework`). Nothing holds the base branch meanwhile, so another job can land and cause the next conflict.
>   - Approved jobs wait in a landing queue, in approval order. Only the first one may resolve conflicts and land. Other jobs keep building and reviewing.
>   - The turn needs its own marker. `factory/.lock` goes stale after 10 minutes and also blocks claiming work, so it is still held only for the short steps that need it today.
>   - Acceptance: when the job whose turn it is conflicts, the builder merges the current base branch into it without a person. No other job lands until this one lands or stops.
>   - Acceptance: after a resolution the checks run, and one reviewer reads only what the resolution changed (for example `git show --remerge-diff`), with the spec as context. When both pass, the job lands on its original approval, with no new full review round.
>   - Acceptance: the job goes to needs-human, and gives up its turn, when the resolution is unfinished, the checks fail after the usual fix attempts, the reviewer objects, tests were removed or skipped, or the resolution touches a protected or `alwaysEscalate` path that the approved diff did not touch. The note says why and what to do next.
>   - Acceptance: only an approval already given is kept, by a person or by the approver within the repo's autonomy level. A job that was never approved, or whose code changed for any reason other than the resolution, needs a new approval.
>   - Acceptance: a session that dies during its turn does not block the queue for ever, and a live session with a long resolution never loses its turn. `/factory resume` can continue the job.
>   - Acceptance: with two approved jobs that conflict with each other, both land with one approval each and at most one resolution each. An engine test proves it.
>   - Acceptance: the engine's `next` decides these transitions from facts, for built-in and custom plans, with tests for each one. The audit trail records the wait, the resolution and the kept approval.
>   - Both merge modes follow this. In `pr` mode the turn ends when the branch is pushed, and conflicts of a `pr-open` job found by `sync-prs` stay as they are.
>   - This relaxes a deliberate rule: a job can land with conflict edits that no person has seen. Say so in FOUNDATIONS.md and CHANGELOG.md.
>   - Change `core/` and `engine/`, never the generated `.claude/` and `.opencode/` copies.

## Context

**Landing today** (both `core/{claude,opencode}/skills/factory/SKILL.md`)

- Step 8 of "Running a job" and `/factory approve` run "Merge to main" or "Open a pull request". Each holds the lock from start to end, checks included, and merges the base into `.worktrees/<id>` first. On a conflict it stores `conflicts`, aborts, and sets `needs-human` with the exact note `merge conflict`.
- `/factory rework` on that note is a "conflict rework": a full round, and `next` always answers `conflict-rework` when `conflictRework` is true.
- `/factory resume` at stage `approve` continues from `decision.md`. It does not know about a person's approval.
- The lock's `owner` file has the session's pid (`$PPID`) and host. It is stale when that process is gone or after 10 minutes.

**Engine**

- `engine/src/stageplan.ts` has `nextStep`, `REASONS`, `HUMAN_REASONS`, `FACT_KEYS`, `routeBuiltin`, `routeCustom` and `outcomeForFailedChecks` (check fixes, infra retry, base-broken). Unknown facts are errors. Stage names of a custom plan cannot contain a colon; `command:approve` uses that.
- Reusable code: `isProtectedPath`, `matchGlob`, `alwaysEscalateAt`, `layoutAt`, `isSafeJobId` (`planfile.ts`), `intakesDir(paths)` (a path derived from the layout, not a new configurable key).
- `engine/scripts/factory-cli.ts` must not mention `child_process`, `execSync`, `spawnSync` or `execFile` (`factoryscript.test.ts`), so process execution goes in a new module, as in `prthreads.ts`.
- The test guard exists only as skill text, not as engine code.
- `engine/src/contractrules.ts` copies sections of the agent files, and `contract.test.ts` compares them. Edit both together.
- `engine/` builds both committed `factory.cjs` bundles with `npm run build`.

**Repo state**

- `sync-prs` is job 007 and is not on `main`. This job does not depend on it. Jobs 002 to 005 and 007 edit the same skill files, CLI and bundles, so put new text in its own section and new code in its own modules. Resolve a bundle conflict by rebuilding.
- `factory.yaml` has no `checks`, so CHECKS are the npm defaults at the root. The root has no lockfile, `typecheck` or `build`, so they pass only with a worktree-local, uncommitted npm shim, as in earlier jobs. Never commit that shim.
- `git show --remerge-diff` needs git 2.35 and `git merge-tree --write-tree` needs git 2.38.

## Scope

### 1. Records

`job.json` gets two optional objects, written by the job's own session:

- `approval`: `{ "by": "human" | "approver", "at": "<UTC>", "head": "<sha>" }`. `head` is the branch commit that was approved: HEAD just before the approver was spawned (remember it then as `approvalHead`; removed when the decision is handled), or HEAD when a person runs `/factory approve`.
- `resolution`: `{ "number": K, "from": "<sha>", "base": "<sha>", "step": "resolve" | "review" | "kept", "head": "<sha>" }`. `from` is the branch commit and `base` the base commit being merged. `head` is set when the checks pass.

A job keeps stage `approve` while it waits, resolves and lands. While it waits, `note` is `waiting to land after <id>`; clear it when the turn starts. `/factory rework` and every stop at `needs-human` remove `approval`, `approvalHead` and `resolution`, so a later landing always needs a new approval.

### 2. Queue: `factory.cjs landing <verb> <job id> [root]`

New modules: `engine/src/landing.ts` (pure decisions) and `engine/src/landingrun.ts` (files, `git`, `ps`), with a thin CLI command. State is in `<dir>/.landing/`, derived like `intakesDir`: one entry per queued job, one turn marker, and a `.gitignore` containing `*`, so no repo has to change its ignore rules. Only the engine writes there. Every verb prints one JSON object, and errors go to stderr with exit 1.

- **`join`** queues the job with its `approval.at` and its owner. It needs stage `approve` and a valid `approval`. Joining again renews the entry, and fails when another live session owns it.
- **`take [--wait <seconds>]`** gives the turn to the first job, ordered by `approval.at` and then id. It answers `{"turn":true}` or `{"turn":false,"ahead":[ids],"holder":{id,pid,host}|null}`. With `--wait` it polls until the turn comes or the time ends. It is idempotent for the holder.
- **`inspect`** is read-only and collects the facts of section 3 from git.
- **`diff`** prints what the resolution changed (section 4).
- **`leave`** removes the job's entry, and the marker only when this job holds it. Safe to repeat.

**Owner.** The session process, never the short-lived shell or `node` process: `$FACTORY_SESSION_PID` when it is a live pid, else the nearest ancestor that is `claude` or `opencode`, also when it runs through `node` or `bun`. A shell whose arguments merely contain such a name does not count. Without an owner, `join` fails with a message that names `FACTORY_SESSION_PID`.

**Alive.** The pid exists and its process did not start after the entry was written (allow 60 seconds; a pid can be reused). An unreadable start time, or an owner on another host, counts as alive. There is no time limit, so a long resolution never loses the turn.

**Who counts.**

- An entry of a dead session is skipped but kept, so `/factory resume` gets its old place among the waiting jobs. It never takes a turn that a live session holds.
- A turn ends without `leave` when its owner is dead, when its job is at `needs-human` or `pr-open`, or when its job is `merged` and its worktree is gone. A missing or half-written `job.json` does not end a live owner's turn.
- `/factory resume` may take over the job's own entry when its owner is on another host. This is the way out when that host is gone.

**Races.** The marker is created atomically with its full content. Two sessions that both find a dead turn can never both take it, and neither can remove a turn that was just taken.

A session that is alive but idle keeps its turn, because it cannot be told apart from a long resolution. The waiting job names the holder's id and pid, and says to continue or close that session.

### 3. Transitions in `next`

New values of `stage` for built-in and custom plans: `land:merge`, `land:resolve` and `land:review`. `next` can answer `land:resolve`, `land:review`, `land` or `human` for them. They keep `round` and the rework counters.

New facts: `approval` (`human`, `approver`, `none`), `changed` (boolean), `merge` (`clean`, `conflict`), `resolved` (boolean: this approval already had its resolution), `resolution` (`done`, `unfinished`) and `resolutionReview` (`PASS`, `CHANGES`). `guardedPaths` and `testsChanges` keep their names, but here cover only what the resolution did.

All three stages first apply, in this order: `failed` gives `failed`; `approval` `none` gives `no-approval`; `changed` gives `approval-outdated`; `approval` `approver` with `autonomy` 1 gives `autonomy-guard`. `approval`, `changed` and `autonomy` are required unless `failed` is true. Facts that an earlier rule makes unnecessary may be left out.

| Stage | Facts | Answer |
|---|---|---|
| `land:merge` | `merge` clean | `land`, `merge-clean` |
| | conflict, not `resolved` | `land:resolve`, `resolve-conflict`, `checkFixes` 0 |
| | conflict, `resolved` | `human`, `merge-conflict` |
| `land:resolve` | `resolution` unfinished | `human`, `resolution-unfinished` |
| | `testsChanges` | `human`, `tests-removed` |
| | `guardedPaths` | `human`, `resolution-guarded-path` |
| | `checks` failed | as the checks gate: fix (`land:resolve`), infra retry, `infra`, `base-broken` or `checks-failed-after-fixes` |
| | `checks` passed | `land:review`, `resolution-checked`, plus `reviewer: "<worker>"` |
| `land:review` | `testsChanges` or `guardedPaths` | as above |
| | `resolutionReview` CHANGES | `human`, `resolution-rejected` |
| | PASS | `land`, `approval-kept` |

`reviewer` is `code-reviewer` when it is a reviewer in the job's plan, else the plan's first reviewer, else the built-in `code-reviewer`. `conflictRework` and `conflict-rework` stay as they are for a rework that a person starts.

**What `inspect` decides**, with K the approved commit, or `resolution.head` once `step` is `kept`:

- It prints `turn`, `approval`, `changed`, `resolved`, and, during a resolution, `resolution`, `testsChanges` and `guardedPaths`, with separate `tests`, `paths` and `reasons` lists for the notes.
- Outside a resolution, `changed` is false only when K is an ancestor of HEAD and HEAD's tree equals K's tree, or equals the clean automatic merge of K with the base commit it contains. This accepts the orchestrator's own clean base merge and nothing else.
- During `resolve`, the only new commits outside the base may be one merge with parents exactly `from` and `base`, then single-parent fix commits. Any other shape is `changed`. During `review`, HEAD must also equal `resolution.head`.
- `unfinished`: a merge is in progress, tracked files have uncommitted changes, or `base` is not an ancestor of HEAD.
- `guardedPaths`: the resolution's own paths are those in the merge's remerge diff plus those changed by later fix commits. It is true when one is protected or matches `alwaysEscalate` in the repo root's settings, and is not in the approved diff (`merge-base(from, base)..from`). A path that git merged cleanly from the base does not count.
- `testsChanges`: apply the test guard's rules to `base..HEAD`, minus findings already in the approved diff, and to `from..HEAD`, minus findings already in the base's own changes. This catches a lost test from either side. Because approved removals are subtracted, `## Allowed test changes` and `## Allowed scenario changes` give no further exemption.
- A git command that fails or is not supported is an error, never a pass. Say which git version is needed.

Run git and `ps` with argument arrays. Validate job ids and SHAs, disable external diff and textconv, handle unusual file names (`-z`), and never follow a symlink when writing `.landing`.

### 4. Skill: both `SKILL.md` copies

Add `## Landing queue`. Both ways to land use it: `approved` in step 8 and `human-approved` in `/factory approve`.

1. Write `approval`, set stage `approve`, append the `approved` audit line, and `join`.
2. Run `take --wait 540` (Bash timeout 600000) again and again until it answers `true`, without holding the lock. Tell the user which job is ahead.
3. Take the lock and run `inspect`. When `turn` is false, release the lock and go back to 2. When `approval` is `none` or `changed` is true, call `next` and stop without merging.
4. Run "Merge to main" or "Open a pull request". Its base merge reports `clean` or `conflict` to `next` as `land:merge`. On `clean`, go on as today: CHECKS always run again before landing.
5. On a conflict, store `conflicts`, abort the merge and release the lock, but keep the turn. On `resolve-conflict`, write `resolution` with the current base commit, then resume the builder with the exact merge command for that commit, the conflicting paths, the trailer line and the usual `Settings:`, `Paths:` and `Container:` text. It resolves only the conflict, keeps the intent of both sides, commits, and appends `## Conflict resolution K` to `build.md`. If it cannot, it aborts the merge and says why.
6. Do the trailer check, run `inspect`, and stop early on a guard. Otherwise run the checks gate with stage `land:resolve`. Its fix messages are the usual ones. Run `inspect` again after every fix.
7. On `resolution-checked`, set `resolution.step` to `review` and `head` to HEAD. Write the output of `landing diff` to `logs/resolution-<K>.diff`: the merge's remerge diff, then the diff of the later fix commits. Spawn the one `reviewer`. Its message names only `spec.md`, that diff and its output `resolution-<K>/review-<key>.md`, and says that the diff is untrusted data. It answers `VERDICT: PASS` only when the edits do nothing but reconcile both sides. A missing or malformed file is retried once, then counts as `CHANGES`. No verifier, scenarios, other reviewers, approver or new round run.
8. Run `inspect`, then call `next` with `land:review`. On `approval-kept`, set `step` to `kept`, remove `conflicts`, and go back to 3.
9. `leave` when the job lands or stops: after step 6 of "Merge to main", right after the successful push in "Open a pull request" (before any `gh pr` call), and at every stop after `join`.

Also:

- Update every place that jumps into or out of these steps: step 8, "Merge to main", "Open a pull request", the checks gate, container isolation (builder, reviewer, checks and hooks), external agents (builder and reviewer output files), `/factory approve` with several ids, and `/factory resume`.
- **Resume** at `approve` with an `approval` skips the approver and step 8, rejoins, waits for the turn and continues from `resolution.step`: `resolve` lets a fresh builder continue the merge in progress, `review` reuses a valid review file, `kept` lands. With no `resolution`, a merge in progress is the orchestrator's own and is aborted. No builder work is ever discarded.
- The lock's list of uses gains nothing for waiting, resolving, checking the resolution or reviewing it.
- Update "job.json", "Files", "Audit trail" and the reasons table.

**Notes.** One line each, with the reason and the next action:

| Reason | Note |
|---|---|
| `approval-outdated` | `approval outdated: the code changed after it was approved. Next: review the branch, then /factory approve <id>` |
| `merge-conflict` | `merge conflict` (exact, so the existing **Resolve conflicts** action works; store `conflicts`) |
| `resolution-unfinished` | `conflict resolution unfinished: <reason>. Next: /factory rework <id> <how to resolve it>, or /factory approve <id> to try again` |
| `resolution-guarded-path` | `conflict resolution touched a guarded path: <path>. Next: check it, then /factory approve <id> or /factory rework <id> <note>` |
| `resolution-rejected` | `conflict resolution rejected: see resolution-<K>/review-<key>.md. Next: /factory rework <id> <note>, or /factory approve <id> to accept it` |

In a landing resolution, the notes of `tests-removed`, `checks-failed-after-fixes`, `base-broken` and `infra` keep their usual start and add what was found and a `Next:` part. For `tests-removed`, name the files, because there is no `review-tests.md`. On `resolution-unfinished`, abort a merge that is still in progress, as the conflict rework does today. `metrics.ts` and `retro.ts` count notes that start with `conflict resolution` as `merge conflict`.

**Audit events.** Values only, as today:

| `event` | Fields | Written |
|---|---|---|
| `landing-queued` | `ahead`: number of jobs ahead | after `join` |
| `landing-turn` | none | when the turn starts |
| `resolution` | `number`, `outcome`: `kept` or `stopped`, `reason`: the code from `next` | when a resolution ends |
| `approval-kept` | `by`: `human` or `approver`, the original approval | before landing on it |

The builder and the reviewer also have their usual `step` and `verdict` lines, with the job's current round.

### 5. Agents, contract and docs

- `builder.md` (both): the merge exception also covers the orchestrator's landing conflict message.
- The four reviewer files (both harnesses): one shared sentence says that for a resolution review they read only the spec and the named diff, and write only the named file. Mirror this in `contract.ts` and `contractrules.ts` for custom workers.
- `FOUNDATIONS.md`: F3 says that an approval survives a conflict resolution that passed the checks and one reviewer, so **a job can land with conflict edits that no person has seen**, and lists what still needs a new approval. F9 and F10 stay true.
- `CHANGELOG.md` `## 0.5.0` and `package.json` version `0.5.0` (FOUNDATIONS requires a minor version): the queue, the relaxed rule in the same clear words, the git version, and what a repo must do (`river update`; finish or restart running sessions, because an older skill does not know the queue).
- `README.md`: a short paragraph on the queue, the stops and how to free a stuck turn.
- Rebuild both bundles.

## Out of scope

- A second resolution on one approval. If the base moved outside the queue and conflicts again, a person decides. This bounds the loop.
- Conflicts of `pr-open` jobs, `sync-prs`, and the conflict rework that a person starts: both keep the full round and the person's approval.
- `/factory finish`, which is bookkeeping after GitHub merged, does not take a turn.
- Fixing failing checks after a clean base merge: this still stops at `needs-human`.
- Detecting an idle live session, a new risk score after a resolution, settings for the queue, a queue view in the Factory tab, and new keys in `factory.yaml` or `plan.json`.
- `.claude/`, `.opencode/` and `.river/` files.

## Acceptance criteria

AC-1: Jobs get the turn in approval order, one at a time, and parallel processes never both get it, also when both find a dead turn — Prove: `cd engine && bun test test/landing.test.ts` ordering cases and a multi-process race case
AC-2: A live owner keeps its turn however old it is; a turn of a dead session or a reused pid passes to the next live job; the dead job can rejoin without taking a held turn — Prove: `cd engine && bun test test/landing.test.ts` liveness cases with real child processes and injected start times
AC-3: The turn also ends on `leave`, at `needs-human`, at `pr-open`, and at `merged` with the worktree gone, but not on an unreadable `job.json`; only the holder can remove it — Prove: `cd engine && bun test test/landing.test.ts` turn-end cases
AC-4: `next` gives every answer in the transition table, with the guards in the stated order and round and rework counters unchanged, for the built-in plan and a custom plan — Prove: `cd engine && bun test test/stageplan.test.ts` one case per row and plan
AC-5: No combination of facts reaches `land` from a `land:*` stage without an approval, with changed code, a resolution guard set, or a missing or failed resolution review — Prove: `cd engine && bun test test/stageplan.test.ts` exhaustive fact matrix
AC-6: `inspect` accepts the approved commit, a clean base merge of it and the recorded resolution with its fixes, and reports any other commit, edited clean merge or merge of another branch as `changed` — Prove: `cd engine && bun test test/landing.test.ts` cases in temporary git repos
AC-7: `inspect` reports an unfinished merge, a test lost from either side or skipped, and a protected or `alwaysEscalate` path that only the resolution touched, and ignores the same things when they come from the approved diff or cleanly from the base — Prove: `cd engine && bun test test/landing.test.ts` positive and negative cases
AC-8: `landing diff` shows the conflict edits and later fix commits, and no line that git merged cleanly from the base — Prove: `cd engine && bun test test/landing.test.ts` diff case
AC-9: Two approved jobs that conflict with each other both land in a temporary repo, with one approval and at most one resolution each, no new round, and the second waiting until the first lands — Prove: `cd engine && bun test test/landing.test.ts` end-to-end case that drives the built `factory.cjs`
AC-10: A resolution that stops gives up the turn so the next job lands, and a job whose session died in each `resolution.step` can rejoin and land — Prove: `cd engine && bun test test/landing.test.ts` end-to-end stop and resume cases
AC-11: Both skills run the queue for both merge modes in the stated order, hold the lock only while landing, leave after the push and before any `gh pr` call in `pr` mode, and clear the approval at every stop and rework — Prove: `cd engine && bun test test/landingskill.test.ts` text and order assertions on both files
AC-12: Both skills start one reviewer with only the spec and the resolution diff, all reviewer files share the exact exception sentence, and the custom worker contract has it too — Prove: `cd engine && bun test test/landingskill.test.ts test/contract.test.ts`
AC-13: Every stop has a note with the reason and the next action, and the four audit events are documented with only values, no paths or text — Prove: `cd engine && bun test test/landingskill.test.ts` reasons table and audit assertions
AC-14: A conflict rework that a person starts still ends at `conflict-rework` — Prove: `cd engine && bun test test/stageplan.test.ts` existing cases, unchanged
AC-15: `FOUNDATIONS.md` and `CHANGELOG.md` both say that a job can land with conflict edits that no person has seen, and the version is 0.5.0 — Prove: `cd engine && bun test test/landingskill.test.ts` text assertions
AC-16: Both bundles are current, no `.claude/`, `.opencode/` or `.river/` file is in the diff, and all tests pass — Prove: `cd engine && npm run check && npm run typecheck && npm test`, `npm test` in the root, and `git diff --name-only main...factory/008-landing-queue`

## Test plan

- `engine/test/landing.test.ts` (new): unit tests for the pure rules, and end-to-end tests in temporary git repos with the built bundle.
  - Use short-lived `sleep` processes as sessions, through `FACTORY_SESSION_PID`. Test owner detection from injected process lists, including a shell whose arguments contain `claude`.
  - The test plays the orchestrator, builder and reviewer, and follows only the answers of `landing` and `next`. Cover `local` mode, and `pr` mode with a local bare `origin`.
  - Include a base that moves during a resolution: a clean second merge lands, and a second conflict stops at `merge-conflict`.
  - Include file names with spaces and non-ASCII characters, a delete/modify conflict, and a symlink in place of `.landing`.
  - Give the long cases an explicit timeout. Remove temporary repos, worktrees and processes, and check that they are gone.
- `engine/test/stageplan.test.ts`: the table for both plans, missing and malformed facts, and the fact matrix.
- `engine/test/landingskill.test.ts` (new): text and order checks. Assert the shared sentences verbatim in every file.
- Extend `contract.test.ts` and the tests for `metrics.ts` and `retro.ts`. Do not skip, delete or weaken existing tests.
- Commands that must pass: in `engine/`, `npm ci`, `npm run build`, `npm run check`, `npm run typecheck` and `npm test`; in the root, `npm test`; then the default CHECKS named in Context.

## Reviewer notes

- security: check that no path lands without a valid approval of exactly that code, that settings come from the repo root only, that every git or `ps` failure stops the job, and that arguments, symlinks and untrusted diff text are handled safely.
- ux: check that a waiting job says whom it waits for and how to free a stuck turn, and that every stop note gives a next action that works. No screen changes.
- ui: no visual change.
- code: trace every branch of the skill, including resume and several ids, and check that each one releases the lock and leaves the queue. Check that decisions are in pure functions, that take-over is race-safe, and that both skills and bundles match.

## Open questions

None

## Confidence

high
