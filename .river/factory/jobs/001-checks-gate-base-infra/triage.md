TRIAGE: ready
the acceptance criteria name observable transitions with reasons `base-broken` and `infra`, which engine tests can check.

## Why
No merged jobs exist in `.river/factory/jobs` or a board, and the backlog has no item asking for the same outcome. The closest item, "Support advisory checks and one visible retry for flaky checks", lets a person mark checks advisory; this job instead classifies a failure as broken base, infra or builder fault and adds no advisory setting. Its acceptance lines are concrete enough to test.
