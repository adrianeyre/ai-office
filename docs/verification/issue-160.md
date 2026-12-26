# Issue #160: Agents — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

An Agent's sandbox, or a Manager's chat session, is told of the Gateway's MCP address only while it may use a server (`packages/orchestrator/src/sandbox/mcp.ts`), and signs in with the Gateway Key it already holds.

## Acceptance criteria

- [x] **AC1:** Access is a row in `mcp_server_access`, and only the Owner's switch adds one. `e2e/tests/mcp-servers.spec.ts` checks a new Floor's whole team has none.
- [x] **AC2:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "gives and takes access"; `agent-settings-page.test.tsx`: "shows what the Agent may use". Both are the one component on the one API. `apps/server/src/mcp-servers/routes.test.ts` for the proof.
- [x] **AC3:** `e2e/tests/mcp-servers.spec.ts`: a coder, a QA Agent, a docs Agent and a Manager each use a tool. There is no Docker in these tests, so a standard MCP client makes each call, with the key and address AI Office gives that Agent's sandbox or chat session. AC4 is the same with the real agent tools.
- [x] **AC4:** Tried by hand on 2026-12-26, in the sandbox images' own versions, each listing and calling a fake server's tool with an Agent's own key: Claude Code 2.1.287 (in MCP 2026-07-28), Codex 0.162.1 (2025-06-18) and opencode 1.19.0 (2025-11-25). Claude Code and Codex did so in the Manager chat's mode too. All three can, so none is shown as unable.
- [x] **AC5:** `e2e/tests/mcp-servers.spec.ts` for the switch and a call; `packages/gateway/src/mcp/mcp.test.ts`: "gives access only to a caller that can use tools".
- [x] **AC6:** `packages/orchestrator/src/sandbox/mcp.test.ts`: what a sandbox gets differs only by the address and its own key under a second name. `runner.pen-test.test.ts` passes.
- [x] **AC7:** `packages/orchestrator/src/sandbox/mcp.test.ts`: "still reads no MCP server the repository names (P1-9)".
- [x] **AC8:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "cannot pass its words off as AI Office's, or end the untrusted part". `packages/gateway/src/mcp/mcp.test.ts`: "asks the tool-call screen before an Agent's call goes on".
- [x] **AC9:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "warns before an Agent can both read outside content and act without asking (FR-291)".
- [x] **AC10:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
