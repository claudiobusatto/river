VERDICT: PASS
All three round-1 UX findings are fixed and proven, every AC evidence row is present and supported, and no new UX gap was introduced.

## Findings
- UX-1: resolved — `core/{claude,opencode}/skills/factory/SKILL.md` step 1 now sets `note` to `waiting to land after <the first id of ahead>` and tells the user which job is ahead right after `landing join` when `ahead` is non-empty, before the first `take`; `engine/test/landingskill.test.ts` asserts the sentence and its placement in the join step for both copies.
- UX-2: resolved — step 2 now explains `holder: null` ("the job ahead has not taken the turn yet") and, for a holder on another host, names `/factory resume <holder id>` as the way out if that host is gone; `README.md` names `<holder id>` too; `landingskill.test.ts` asserts both.
- UX-3: resolved — `engine/scripts/factory-cli.ts` prints the bare error line (no `landing: ` prefix) and `GIT_NEEDED_TEXT`/the too-old git error in `engine/src/landingrun.ts` no longer carry their own `Next:`; no `Next:` remains in `landingrun.ts`, so a failed landing note has one `landing <verb>: ` prefix and one `Next:` action. Covered by `engine/test/landing.test.ts`.
- [nit] `merge-conflict` note stays the exact `merge conflict` text with no `Next:` clause, as the spec requires so the Factory tab's **Resolve conflicts** action keeps working; the Stop step tells the user the note and commands, so this is intentional.

```findings
- id: UX-1
  status: resolved
- id: UX-2
  status: resolved
- id: UX-3
  status: resolved
```
