ESTIMATE: 540
new engine module with paginated gh GraphQL lookups and three CLI commands, a large fake-gh test suite, and matching edits to both SKILL.md copies plus rebuild

## Breakdown
- `engine/src/prthreads.ts` pure logic: GraphQL response parsing/validation, thread classification and counts, marker detection, `threads.json`/`threads.md` rendering, `build.md` thread-responses parsing, reply construction and safe error formatting: 150
- `gh` execution in engine: thread/comment pagination, collaborator permission cache, `pr-reply` posting with idempotent pass marker and no-resolve guard, symlink-safe writes: 120
- CLI registration and usage for `pr-threads`, `pr-replies`, `pr-reply` in `factory-cli.ts`, rebuild both committed bundles: 50
- `engine/test/prthreads.test.ts`: unit tests plus fake-`gh` bundled-CLI scenarios (pagination, permissions, bots/deleted, marker idempotency, failures, invalid inputs) and skill-text parity assertions: 150
- Skill docs: `## Pull request thread rework`, rework/Open a pull request/Files/Commands edits in both `SKILL.md` copies and `core/opencode/commands/factory.md`: 50
- Run engine build/check/typecheck/tests and root `npm test`, fix what they find: 20
