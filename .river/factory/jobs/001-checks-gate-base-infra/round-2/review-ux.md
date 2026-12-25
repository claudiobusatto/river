VERDICT: PASS
The two new needs-human notes name the failing command and make clear whether the merge base or the environment broke; no screens change.

## Findings
- [nit] core/claude/skills/factory/SKILL.md:1296: the `base-broken` and `infra` rows give only the note text, with no action hint like the `spec-needs-answers` / `spec-waits-for-approval` rows have. The general `## Running a job` rule ("tell the user which commands they can run next") covers the conversation, and the spec pins these exact notes, so a Factory tab reader who only sees `base broken: <command> exited <code> on the merge base` or `infra failure: <command> exited <code> (<kind>) after a retry` must infer the next step (fix the base branch and rework; install the missing tool / free disk / fix the network and rework). Adding a short "a person fixes ... and runs `/factory rework <id>`" clause after the note code span in each row would make the next action explicit without changing the pinned note strings.

```findings
- id: UX-1
  severity: minor
  file: core/claude/skills/factory/SKILL.md
  line: 1296
  claim: "The two new needs-human reason-table rows state what broke but not what the person can do next."
  evidence: "Both rows hold only the note text, while the spec-needs-answers and spec-waits-for-approval rows add the person's next command; the kinds are already plain words (missing tool, disk full, network) and the general Running a job rule still tells the user the next commands in the conversation."
  suggested_proof: "Read the two rows in both core SKILL.md copies; adding an action clause after the note span in each row would make the next step explicit without changing the pinned note strings."
```
