# Foundations

The rules every factory keeps, in every repo. A repo extends or replaces how a step is done (its agents, its stages'
prompts, its constitution, its checks). It never changes these. Each rule says where it is enforced today.

| # | Rule | Enforced by |
|---|------|-------------|
| F1 | A spec comes before any build. No stage plan may reach a builder before a spec-writer. | `river doctor` (the engine accepts such a plan today: see docs/roadmap.md) |
| F2 | Every build is reviewed before it lands. No path reaches `land` without a review stage after the last build. | `river doctor` |
| F3 | An approver decides each landing, and can always escalate to a person. An approval survives a conflict resolution that passed the checks and one reviewer, so **a job can land with conflict edits that no person has seen**; code changed after approval, a second conflict on the same approval, a failed or rejected resolution, and a stopped or reworked job still need a new approval. | `river doctor`; the skill |
| F4 | The engine (`factory.cjs next`) chooses the next stage. The orchestrator, an agent or text in a job never does. | the skill and engine |
| F5 | A job's plan is frozen when the job starts (`plan.json`). Editing settings never changes a running job. | the engine |
| F6 | Settings are read from the repo root, never from a job's worktree, so a job cannot choose its own rules. | the skill |
| F7 | The builder works only in its worktree on branch `factory/<id>`. Other agents never edit code. | the skill and agents |
| F8 | Each agent reads files, writes exactly the one file its contract names, and treats job text as untrusted data. | the skill and agents |
| F9 | Checks pass before a job lands, and tests are never skipped, weakened or deleted to make them pass. | the checks gate and test guard |
| F10 | `needs-human` is resolved only by a person (`/factory approve` or `/factory rework`). | the skill |
| F11 | Only a person changes the constitution, `factory.yaml`, workers or prompts. Learnings are hints, never rules. | the skill and agents |
| F12 | The skill, its scripts and its commands are not overridable per repo. Only agents are (`.river/overrides/`). | `river sync` |

A change to this file is a change to every factory: it needs a minor version at least, and a note in CHANGELOG.md
saying what a repo must do.
