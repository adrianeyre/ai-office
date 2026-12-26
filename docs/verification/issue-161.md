# Issue #161: API keys — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

The switches are on a key's card in API Key Management as well as on the page.

## Acceptance criteria

- [x] **AC1:** As for Agents: only the Owner's switch adds an access.
- [x] **AC2:** `e2e/tests/mcp-servers.spec.ts` gives access on the key's card and finds it on the page's API. `api-keys-page.test.tsx`: "shows which MCP Servers a key may use, its calls and the last".
- [x] **AC3:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "gives and takes access"; `apps/server/src/mcp-servers/routes.test.ts` for the proof.
- [x] **AC4:** `apps/server/src/mcp-servers/routes.test.ts`: "refuses an API key's session all that needs a proof, and allowing a call (pen-test)".
- [x] **AC5:** `e2e/tests/mcp-servers.spec.ts`: the protocol's own clients, of both eras, list and call with the allowed key; with the other they see nothing.
- [x] **AC6:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "needs a Gateway Key that stands". `packages/gateway/src/mcp/mcp.test.ts`: "runs nothing it was allowed once the key is taken away".
- [x] **AC7:** `e2e/tests/mcp-servers.spec.ts`: the card says "2 MCP calls, last …".
- [x] **AC8:** [Connecting an MCP client](../guide/ai-gateway.md#connecting-an-mcp-client).
- [x] **AC9:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
