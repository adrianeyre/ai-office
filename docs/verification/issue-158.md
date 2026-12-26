# Issue #158: Tools' settings — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

A tool is allow, ask or off, for every caller. `servers.ts` keeps them; `tools.tsx` shows them.

## Acceptance criteria

- [x] **AC1:** `packages/gateway/src/mcp/mcp.test.ts`, `apps/server/src/mcp-servers/routes.test.ts` and `e2e/tests/mcp-servers.spec.ts`: a new server offers nothing until its tools are confirmed.
- [x] **AC2:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "reviews tools". The panel says "Whether a tool only reads is the server's own word".
- [x] **AC3:** `packages/gateway/src/mcp/mcp.test.ts`: "turns off a tool added or changed later, until it is reviewed", with its Notice.
- [x] **AC4:** The same, and `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "reviews tools: what changed, before and after".
- [x] **AC5:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "cannot have a tool loosened without the Owner's proof, by any route".
- [x] **AC6:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "shows a server's text as text, never as markup, with what cannot be seen written out (pen-test)".
- [x] **AC7:** Ask is built in the same pull request (#162), so there was never a time without it.
- [x] **AC8:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
