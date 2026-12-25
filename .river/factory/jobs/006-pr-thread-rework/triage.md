TRIAGE: ready
the new rework command, its thread filtering and its replies can be tested and checked against GitHub

## Why
Compared with the one merged job (001-checks-gate-base-infra) and the other jobs in progress or needs-human (002-005): none asks for reworking a pull request from its unresolved review threads or for replying to them. Compared with the remaining unchecked backlog items (base-branch update, bugfix test proof, review loop early stop, advisory checks, stage plan validation, budgets, check proposals): none asks for this outcome. The feature has concrete acceptance criteria: only unresolved threads from users with write access, counts of excluded comments, untrusted-data handling, the usual checks/reviewers/approver before push, one reply per thread without resolving, skipping threads whose last comment is the factory's reply, and doing nothing when no threads remain.
