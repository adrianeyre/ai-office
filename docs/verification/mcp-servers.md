# MCP Servers (#148): the checks

For issues [#155](issue-155.md), [#156](issue-156.md), [#157](issue-157.md),
[#158](issue-158.md), [#159](issue-159.md), [#160](issue-160.md),
[#161](issue-161.md), [#162](issue-162.md), [#163](issue-163.md),
[#164](issue-164.md), [#165](issue-165.md) and [#166](issue-166.md).

Run on 2026-12-26 on macOS (Apple M5 Max, Node 26, Docker 29.10.2), at commit
`8eacb20`. Only documents have changed since. `main` was at `61cbb4c`, which
this branch already holds.

| Check | Result |
| --- | --- |
| `pnpm lint` | ESLint passes. Prettier names four files, none in the repository: a design tool's local files |
| `pnpm typecheck`, `pnpm build` | Pass |
| `pnpm test` | Ten failures, each also on `main`. See below: this took more than one run |
| `pnpm e2e --workers=1` | 66 passed |
| `pnpm --filter @ai-office/e2e prototype` | 7 passed, at 60 frames a second |
| `docker build .` | Builds, with no MCP test package in the image |

## `pnpm test`

The one full run gave 59 failed, 7,832 passed and 23 skipped, and could not
start 15 of the web app's test files at all. The machine was busy with other
work and a virus scanner. Every file that failed or did not start was run
again, a few at a time:

- **40 failures in `packages/orchestrator`:** all 157 tests of those files pass
  with `TMPDIR` set to a path that is not a link. macOS's own is one, and
  the sandbox library then takes a worktree for another. `fresh-start.test.ts`,
  tried on `main`, fails and passes in the same way. That run also reported
  an uncaught `spawn sh ENOENT` during `src/review/loop.test.ts`, most likely from a
  command begun in a folder the test had removed. This branch does not
  change that test.
- **The 15 files that did not start:** they pass.
- **`ai-accounts-card.test.tsx` and `floor-layout.test.ts`:** passed once given
  longer; they had timed out.
- **The other web failures**, one of them in `mcp-servers-page.test.tsx`, which
  had timed out: pass, but for the six below.

What is left fails on `main` too, in the same number:

- six in `apps/web/src/whiteboard.test.tsx`, over how a date is written;
- four in `docker/sandbox-dir.pen-test.test.ts`, which needs Linux's `stat`.

## The PRD's scenarios

| Scenario | Where |
| --- | --- |
| 1. Add Gmail | The steps, in `mcp-servers-page.test.tsx`: "adds from the gallery, showing the steps, the scopes and the callback address". The sign-in, in `e2e/tests/mcp-servers.spec.ts`, with a fake service. **Not with Gmail** |
| 2. Ask | `e2e/tests/mcp-servers.spec.ts` |
| 3. It breaks | `e2e/tests/mcp-servers.spec.ts`, and `apps/server/src/mcp-servers/routes.test.ts` for the Notice |
| 4. An API key | `e2e/tests/mcp-servers.spec.ts` |
| 5. Hostile mail | `mcp.pen-test.test.ts`: "sends no code out because an email said to, unless the Owner allows it" |
| 6. Remove | `mcp-servers-page.test.tsx`: "tests, pauses, changes and removes a server"; `mcp.test.ts`: "refuses a waiting call when access goes, the server is paused, or the tool is off" |

## Still the Owner's to do

- Approve the map (#155 AC6, #164 AC1).
- Try each gallery entry with a real account (#165 AC2), Slack and Gmail among
  them (#148 AC3).
- Triage the pen-test's findings, #167 to #180.
