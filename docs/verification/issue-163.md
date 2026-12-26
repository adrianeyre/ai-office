# Issue #163: Health and errors — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

Real calls, a check every 5 minutes and **Test now** set a server's state in `servers.ts`.

## Acceptance criteria

- [x] **AC1:** `packages/gateway/src/mcp/mcp.test.ts`: "is Slow over its limit, Paused when paused, and Checking while it is asked". `e2e/tests/mcp-servers.spec.ts`: it breaks and mends with no reload.
- [x] **AC2:** `packages/gateway/src/mcp/mcp.test.ts`: "takes two failures in a row to be Not working", for each kind, and "shows a refused sign-in at once".
- [x] **AC3:** `packages/gateway/src/mcp/mcp.test.ts`: "leaves the state alone for a tool's own error, or a question".
- [x] **AC4:** `packages/gateway/src/mcp/mcp.test.ts`: "checks by listing tools alone, every 5 minutes and sooner after a failure".
- [x] **AC5:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "says what is wrong, since when, whom it affects and what to press". `packages/gateway/src/mcp/client.test.ts` has a case for each kind the issue lists.
- [x] **AC6:** `packages/gateway/src/mcp/mcp.test.ts`: "…with the server's own words redacted"; `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "shows a server's text as text, never as markup, with what cannot be seen written out (pen-test)".
- [x] **AC7:** `apps/server/src/mcp-servers/routes.test.ts`: "raises one Notice for a server that stops working, and closes it".
- [x] **AC8:** `packages/gateway/src/mcp/mcp.test.ts`: each failure's words to the caller are checked, with whether to try again.
- [x] **AC9:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
