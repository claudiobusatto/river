RETRO: merged
CATEGORY: review-miss

## Outcome
The job was built in two rounds and merged into main as a4f5d71 after a person approved it. Round 1 verify and the ui and security reviewers passed, but the ux and code reviewers returned CHANGES. Their findings were a major step-5 jump that could skip the post-push pr-reply on the existing-prNumber path, a shorthand untrusted-data rule missing its second clause in several agent messages, and failure stops with no next action for the person. Round 2 fixed all of them and every reviewer, the verifier and checks passed. The approver then escalated because the stored risk was high (4708 lines, mostly the two rebuilt factory.cjs bundles, plus one rework round). A person approved, checks passed again, and the job merged. Earlier needs-human lessons for this job are already in learnings.md and are not repeated here.

## Lessons
- factory: a verifier should not PASS an acceptance criterion whose own evidence names an unresolved gap; round 1 passed a skill jump that two reviewers later flagged as major.
- factory: every stop or failure branch in a workflow prompt should name the person's next action, not only the state it sets; reviewers found several such stops with none.
- Edit both SKILL.md copies together and diff their shared thread-rework sections before review; the same jump and clause gaps had to be fixed in each copy.

## Actions
- prompt: have the verifier mark an AC CHANGES or UNKNOWN, not PASS, when its evidence lists a gap or ambiguity in that AC's branch flow.
- check: add a skill-text test that every needs-human stop in the thread-rework sections is followed by a fix-then-approve or fix-then-retry instruction.
