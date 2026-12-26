# Issue #159: Calls through the Gateway — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

`POST /v1/mcp` on the AI Gateway (`endpoint.ts`), which checks each call (`calls.ts`) and forwards it.

## Acceptance criteria

- [x] **AC1:** `packages/gateway/src/mcp/mcp.test.ts`, for both MCP versions, in Postgres.
- [x] **AC2:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "is told the same of a tool that is off, not its own, or not there".
- [x] **AC3:** `packages/gateway/src/mcp/mcp.test.ts`: "applies a change to the next call".
- [x] **AC4:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "never sends a Gateway Key, or a caller's headers, to a server" and "never lets a server's credential back out".
- [x] **AC5:** `packages/gateway/src/mcp/mcp.test.ts`: "refuses the call past the limit, saying which", "defaults to 60 calls a minute", "refuses a result over the limit".
- [x] **AC6:** `packages/gateway/src/mcp/mcp.test.ts`: "records what was asked, never what was answered". `apps/server/src/retention.test.ts` for how long.
- [x] **AC7:** The same test. The browser test looks in the Activity Feed.
- [x] **AC8:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "is not a page in a browser, whatever Browser access its key has".
- [x] **AC9:** The Gateway's own tests pass unchanged.
- [x] **AC10:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
