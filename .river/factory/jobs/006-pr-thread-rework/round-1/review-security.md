VERDICT: PASS
No security blockers: identity and permission filtering, untrusted thread-text handling, symlink-safe writes and reply-only mutations hold up, and all 8 AC evidence rows match the code and tests.

## Findings
- [nit] core/claude/skills/factory/SKILL.md:1448 and core/opencode/skills/factory/SKILL.md:1448: the "Open a pull request" step 5 existing-`prNumber` branch still says "go to step 6" before the new Thread replies paragraph, so a literal reader could skip `pr-reply` on that path. The paragraph itself states it applies to both paths and says to continue to step 6 on success, so this is not a security or acceptance blocker; rewording the existing branch to point at the Thread replies paragraph would make the ordering unambiguous.
