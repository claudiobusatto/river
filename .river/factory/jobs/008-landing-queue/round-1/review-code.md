VERDICT: CHANGES
All checks pass and the acceptance evidence matches the tests, but the turn marker can be revived by `leave` after a `--resume` takeover, wedging the queue, and the new scenario-change guard has no test.

## Findings
- [blocker] `engine/src/landingrun.ts:407` (`runLeave`) together with `engine/src/landing.ts:177` (`turnEnded`, missing-entry check at line 181): removing a job's entry can resurrect a turn that was already over. When another session takes over the job's entry with `join --resume` from another host, the old turn ends only because the entry's owner no longer matches (`sameClaim` is false). If the new owner then runs `leave` without taking the turn (as `/factory rework` does while a job is still at stage `approve`), `runLeave` removes the entry, and `turnEnded` then skips the claim check because the entry is gone; the old turn's owner is on another host, so `isAlive` returns true forever and every other approved job waits on a holder whose job has left the queue. I reproduced this with the built `factory.cjs`: after `join`, `take`, a rewritten other-host marker, `join --resume`, and `leave`, job `002-b`'s `take` returned `{"turn":false,"ahead":["001-a"],"holder":{"id":"001-a","pid":...,"host":"otherhost"}}` while `001-a` had no entry. Fix: in `runLeave`, release the turn whenever the entry being removed belongs to this job and the caller may remove it (for example also when `!sameClaim(entry, turn)`), and/or treat a turn whose job has no queue entry as ended in `turnEnded`. Add a test: resume takeover then `leave` without taking, then the next job's `take` must answer `{"turn":true}`; also cover the crash between removing the entry and claiming the released marker.
- [major] `engine/test/landing.test.ts:692`: `scenarioFindings` (`engine/src/landing.ts:331`) is new behavior wired into `testsChanges` (`engine/src/landingrun.ts:628`), but nothing tests it: `scenarioFindings` is exported yet only called from `inspectGuards`, and no test mentions `scenarios`. A regression in the scenario part of the test guard would let a resolution add, modify or delete files under `factory/scenarios/` and still land on the old approval. Add AC-7 cases where only the resolution changes a scenario file (`testsChanges` true with `scenarios: <path> changed`), and where the approved diff or the base branch changed it (`testsChanges` false).

```findings
- id: LAND-1
  severity: blocker
  file: engine/src/landingrun.ts
  line: 407
  claim: "Leaving after a --resume takeover of a job on another host revives the old turn and blocks the rest of the landing queue."
  evidence: "turnEnded only ends the old turn through the entry-claim mismatch; runLeave removes the entry, after which turnEnded skips that check and isAlive treats the other-host owner as alive forever. Reproduced with the built factory.cjs: after join, take, other-host marker, join --resume and leave for 001-a (no entry left), 002-b's take returned turn false with ahead [\"001-a\"] and holder 001-a on otherhost."
  suggested_proof: "Add a landing.test.ts case that does join, take, other-host marker, join --resume, leave without taking, then asserts the next job's take answers {\"turn\":true}; also assert a turn with no entry is ended."
- id: LAND-2
  severity: major
  file: engine/test/landing.test.ts
  line: 692
  claim: "The new scenario-change part of testsChanges (scenarioFindings) has no test."
  evidence: "scenarioFindings is exported from landing.ts and called only by inspectGuards in landingrun.ts; landing.test.ts contains no scenario test or factory/scenarios fixture, so its add/modify/delete and approved/base subtraction branches are unproven."
  suggested_proof: "Add AC-7 inspect cases in a temp repo with a factory/scenarios file changed only by the resolution (expect testsChanges true and a scenarios finding), and changed only by the approved diff or the base branch (expect false)."
```
