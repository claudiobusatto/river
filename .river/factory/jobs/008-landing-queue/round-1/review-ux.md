VERDICT: CHANGES
Every landing stop note in the tables names a next action that works and AC evidence is complete, but a waiting job stays silent with an empty `note` for up to the first 9-minute `take --wait 540` before telling the user whom it waits for.

## Findings
- [major] core/claude/skills/factory/SKILL.md:1463-1473 (same in core/opencode/skills/factory/SKILL.md:1457-1467): the job's `note` is cleared in step 1 and only set to `waiting to land after <id>` in step 2 when `landing take --wait 540` finally prints `{"turn":false,...}`, i.e. after up to 540 seconds. `landing join` already returns the queue order (`{"joined":true,"ahead":[<ids>]}`), and `viewQueue` puts the holder first, yet step 1 only appends the `landing-queued` line from it; the user is told nothing and the job page shows stage `approve` with an empty note for the whole first wait. This breaks spec section 1 ("While it waits, `note` is `waiting to land after <id>`") and delays "whom it waits for" by up to 9 minutes. Fix: right after `join` in step 1 (or at the start of step 2, before the first `take`), when `ahead` is non-empty, set `note` to `waiting to land after <the first id of ahead>` and tell the user which job is ahead; keep the holder `id`/`pid` follow-up on `turn:false`, once per holder.
- [minor] core/claude/skills/factory/SKILL.md:1470-1472 (same in core/opencode/skills/factory/SKILL.md:1464-1466): the wait message assumes a non-null `holder` and a reachable session, but `landing take` returns `holder: null` when the job ahead has not claimed the turn yet (engine/test/landing.test.ts:337 and :920), so "the `id` and `pid` of the holder" cannot be filled in; and when `holder.host` is another host, "continue that session or close it" is not possible once that host is gone. Fix: say what to tell the user when `holder` is null (which job is next and that it has not taken the turn yet), and when the holder is on another host name the way out: `/factory resume <holder id>` (the takeover in **Resume a landing**). README's "or run `/factory resume <id>`" should name the holder's id too.
- [nit] engine/scripts/factory-cli.ts:229 and core/{claude,opencode}/skills/factory/SKILL.md:1537-1538 (claude; opencode equivalent): the CLI prefixes every stderr line with `landing: ` and the skill's failure note template adds `landing <verb>: <first stderr line>`, so the user-facing note reads `landing take: landing: <message>`, sometimes followed by the message's own "Next:" clause plus the template's `Next: fix it, then /factory approve <id>`. Fix: put the bare error line on stderr (or drop the `landing <verb>: ` prefix) so the note has one prefix and one next action.

```findings
- id: UX-1
  severity: major
  file: core/claude/skills/factory/SKILL.md
  line: 1470
  claim: A waiting job has no note and tells the user nothing for up to 540 seconds, although join already reports who is ahead.
  evidence: Step 1 clears note (line 1464) and only logs the count of ahead; step 2 sets `waiting to land after <id>` and informs the user only on `{"turn":false,...}`, which `take --wait 540` prints only when the wait expires (landingrun.ts runTake loops without output); join already returns `ahead` with the holder first (landingrun.ts:362, landing.ts:207), and the opencode copy has the same text at lines 1457-1467.
  suggested_proof: Assert in engine/test/landingskill.test.ts (both SKILL.md copies) that after `join` with non-empty `ahead` the skill sets the `waiting to land after <first id>` note and tells the user before the first `take --wait`, plus an end-to-end take where job.json's note is set immediately after join while the holder sleeps.
- id: UX-2
  severity: minor
  file: core/claude/skills/factory/SKILL.md
  line: 1471
  claim: The waiting message has no instruction for holder null or for a holder on another host, where the only way out is /factory resume of the holder.
  evidence: "landingrun.ts viewQueue/runTake can return holder null (engine/test/landing.test.ts:337, :920) so the 'id and pid of the holder' instruction cannot be followed; landingrun.ts:353 only lets --resume take over when old.host differs from the current host, and step 2 only says to continue or close that session while README says 'or run /factory resume <id>' without naming the holder's id."
  suggested_proof: Text assertions in engine/test/landingskill.test.ts for both copies that step 2 handles `holder` null and names `/factory resume <the holder id>` for a holder on another host when that host is gone.
- id: UX-3
  severity: minor
  file: engine/scripts/factory-cli.ts
  line: 229
  claim: A failed landing command note repeats the landing prefix and can carry two Next clauses.
  evidence: "printLanding writes the line 'landing: <error>' to stderr while SKILL.md:1538 builds the note as 'landing <verb>: <first stderr line>. Next: fix it, then /factory approve <id>', and several landingrun errors already carry their own Next or run-again text (GIT_NEEDED_TEXT 'Next: update git, then run it again'; runJoin 'continue that session, or close it and run /factory resume <id>')."
  suggested_proof: "Print a landing failure and assert the resulting note contains a single 'landing <verb>: ' prefix and a single 'Next:' clause."
```
