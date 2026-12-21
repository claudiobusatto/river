# Constitution

The facts and rules of {{name}}. Every factory agent reads this file. Reviewers block a diff that breaks a
non-negotiable rule. Lines marked TODO are yours to fill in; the rest is a generic default you can keep, change or
delete. This file belongs to the repo: river never overwrites it.

## Project

- TODO: what the project is, in one or two sentences, and who uses it.
- TODO: the stack (languages, frameworks, storage) and where the main parts live.
- TODO: how a person checks a change by hand: the commands to run and what to open.

## Checks

- TODO: the commands that must pass before a job lands, in order. Keep them in sync with `checks` in
  `.river/factory/factory.yaml`.
- Tests check behavior, not implementation details, and run without network, secrets or a running service unless the
  checks set one up.
- Never skip, focus, disable or delete tests or weaken assertions to make checks pass.

## Conventions

- Match sibling files and existing patterns before adding new ones. New folders and new dependencies are rare.
- Comments are in English and say why, not what.
- Commits are conventional and focused: `feat:`, `fix:`, `test:`, `docs:`, `refactor:`, `chore:`.
- `README.md` is updated when user-facing behavior, setup or commands change.

## Non-negotiable rules

- Never commit secrets, `.env` files or generated output.
- Do not add or upgrade dependencies without a reason the spec states.
- TODO: the rules of this project that a reviewer must block on.

## Review: security

- Every external input is validated where it enters: requests, files, environment, messages from other processes.
- Processes run with argument arrays, never a shell string built from user or job data.
- No secrets in logs, client-visible data, fixtures or error messages.
- New network calls, permissions or dependencies are a finding unless the spec justifies them.
- TODO: this project's trust boundaries.

## Review: ux

- The next action is obvious, and slow or destructive actions confirm first.
- Errors say what went wrong and what to do next.
- Typed input is never lost by a refresh, a failure or a misclick.
- Changed screens are keyboard reachable, with visible focus and readable contrast.
- TODO: the main users of this project and the job each of them comes to do.

## Review: ui

- Changed screens keep the existing visual language; reuse existing components and styles before adding new ones.
- Layouts work from the smallest supported viewport to the largest, without overlap or horizontal scrolling.
- Animations respect `prefers-reduced-motion`.
- TODO: this project's design system, or "no UI" to have the UI reviewer pass quickly.

## Review: code

- A failing check is a blocker.
- Logic lives where a test can reach it; glue code stays thin.
- New behavior has focused tests in the right place.
- TODO: this project's layering rules.

## Escalate when

- A change adds or upgrades dependencies, or changes the toolchain or runtime versions.
- A change touches CI, deployment, secrets handling or the factory configuration.
- A change alters stored data in a way that is not backward compatible.
- TODO: the changes of this project a person must see before they land.
