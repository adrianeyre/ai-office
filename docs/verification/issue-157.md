# Issue #157: Signing in with OAuth — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

`oauth.ts` finds where a server signs in, registers where it can, and does the code flow with PKCE; `connections.ts` keeps and renews what it gave. The callback is `/mcp-servers/callback`.

## Acceptance criteria

- [x] **AC1:** `packages/gateway/src/mcp/mcp.test.ts`: "asks for an OAuth app only where it cannot register itself". `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "adds from the gallery, showing the steps, the scopes and the callback address".
- [x] **AC2:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "asks for no client ID where the service registers AI Office itself". `e2e/tests/mcp-servers.spec.ts` signs in so in a browser.
- [x] **AC3:** `packages/gateway/src/mcp/mcp.test.ts`: "renews a sign-in once for two calls at the same time".
- [x] **AC4:** `apps/server/src/mcp-servers/routes.test.ts`: "signs in with OAuth, renews nothing twice, and withdraws it at the end".
- [x] **AC5:** `packages/gateway/src/mcp/mcp.test.ts`: "uses each sign-in's answer once, in time, and from its own service".
- [x] **AC6:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "cannot send the sign-in to an internal address".
- [x] **AC7:** `apps/server/src/mcp-servers/routes.test.ts`, as AC4; `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`, "tests, pauses, changes and removes a server", for the words.
- [x] **AC8:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "never lets a server's credential back out". `apps/server/src/reseal.test.ts` covers replacing `ENCRYPTION_KEY`.
- [x] **AC9:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
