TRIAGE: ready
the queue order, the turn marker, the resolution checks and the two-job conflict case can each be shown by an engine test and by reading the code.

## Why
- Merged jobs checked: 001-checks-gate-base-infra and 006-pr-thread-rework. Neither covers approval queues, conflict resolution or landing order, so no duplicate.
- Jobs in other stages (002, 003, 004, 005 in needs-human; 007 in build) were not counted as merged, and they do not ask for the same outcome anyway.
- Queued backlog items (bugfix regression proof, not-converging review loop, advisory checks, stage plan refusal, budgets, proposed checks) are about other areas. None asks for a landing queue or conflict resolution, so no duplicate.
- The criteria are concrete: a conflicting job resolves without a person, the checks and a reviewer over the resolution run, the approval is kept, and a two-job conflict lands with one approval each. Each can be tested, so it is not needs-criteria.
- Note: `.river/factory/board.json` does not exist in this repo, so the merged-jobs list came from the `job.json` files only.
