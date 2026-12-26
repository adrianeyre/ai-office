# Issue #162: Tools that ask — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

A call to a tool set to ask waits in `calls.ts` while an action Notice is open.

## Acceptance criteria

- [x] **AC1:** `e2e/tests/mcp-servers.spec.ts`: the Notice shows `Ship it <b>now</b>` as typed. `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "shows the Owner what would be hidden or read backwards". Inputs that hold what looks like a credential are refused unasked, because the Notice could not show them whole (FR-295).
- [x] **AC2:** `e2e/tests/mcp-servers.spec.ts`: it runs once with those inputs. `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "cannot answer its own question, or run a call twice with one answer".
- [x] **AC3:** `packages/gateway/src/mcp/mcp.test.ts`: "tells the caller when they do not answer in time".
- [x] **AC4:** `packages/gateway/src/mcp/mcp.test.ts`: "runs nothing once the caller has gone"; `packages/gateway/src/mcp/mcp.pen-test.test.ts`, as AC2.
- [x] **AC5:** `packages/gateway/src/mcp/mcp.test.ts`: "refuses a waiting call when access goes, the server is paused, or the tool is off".
- [x] **AC6:** `packages/gateway/src/mcp/mcp.test.ts`, the restart case, in Postgres.
- [x] **AC7:** Tried by hand on 2026-12-26: Claude Code, Codex and opencode in a sandbox's configuration, and Claude Code and Codex in the Manager chat's, each held one call for 575 seconds and then got its answer. Their limit is 12 minutes (`packages/orchestrator/src/sandbox/mcp.test.ts`: "waits longer than the Owner may take to answer").
- [x] **AC8:** `mcp_calls` keeps the answer, when and by whom; the restart and answer tests read them back.
- [x] **AC9:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
