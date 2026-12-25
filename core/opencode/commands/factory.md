---
description: Run the software factory — <feature> | next | approve <job-id> | rework <job-id> <note> | rework <job-id> --threads | finish <job-id> | resume <job-id> | score <job-id> | plan [--next] <idea> | replan <slug> <note> | onboard
---

Use the `skill` tool to load the skill with id `factory` (`.opencode/skills/factory/SKILL.md`), then act as its
`/factory` orchestrator for this argument:

$ARGUMENTS

When you run it under OpenCode:

- Spawn factory roles with the `subagent` tool, using the agent id exactly as the skill names it: `triager`,
  `spec-writer`, `builder`, `estimator`, `security-reviewer`, `ux-reviewer`, `ui-reviewer`, `code-reviewer`,
  `approver`, `planner`.
- Ignore the Claude model aliases (`opus`, `sonnet`, `haiku`, `fable`) in the `models` map of
  `factory/settings.json`, and in `model` and `workers.<role>.model` of `factory/factory.yaml`: OpenCode does not resolve them. Pass no model, so the role's configured model (or this
  session's) applies.
- Resume a subagent for a rework round by handing its returned `sessionID` back to the `subagent` tool with the
  round-N message the skill describes.
- Use the `question` tool where the skill says AskUserQuestion, and the shell tool's background option where it
  says `run_in_background`.
- Run independent subagents in parallel by putting their `subagent` calls in one message, where the skill says to
  spawn them in one message.
- Where the skill reads `model:` from `.claude/agents/<role>.md`, read it from `.opencode/agents/<role>.md` instead,
  and leave `models.<role>` out of `job.json` unless a model was actually pinned or passed.
