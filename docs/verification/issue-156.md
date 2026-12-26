# Issue #156: Adding, pausing and removing MCP Servers — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

`packages/gateway/src/mcp/` holds the client, the servers and their store; `apps/server/src/mcp-servers/` the API; `packages/mcp-testing/` a fake server for tests, whose source and dependencies stay out of the runtime image (checked by building it).

## Acceptance criteria

- [x] **AC1:** `packages/gateway/src/mcp/mcp.test.ts`: "adds a server with a token or none, and says why it cannot". `e2e/tests/mcp-servers.spec.ts` does it in a browser.
- [x] **AC2:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "cannot be at an internal address, by form, name or redirect".
- [x] **AC3:** `packages/gateway/src/mcp/client.test.ts` runs against the fake server and against servers built with the protocol's own two SDKs, in both eras. Google's three real servers answered it in 2026-07-28 (see [#165](issue-165.md)).
- [x] **AC4:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "keeps each server's credential to itself", "never lets a server's credential back out". `apps/server/src/mcp-servers/routes.test.ts` searches the export; `e2e/tests/mcp-servers.spec.ts` the server's log.
- [x] **AC5:** `apps/server/src/mcp-servers/routes.test.ts`: "asks for a proof of the Owner before loosening anything, and never for tightening" and "refuses an API key's session all that needs a proof, and allowing a call (pen-test)".
- [x] **AC6:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "tests, pauses, changes and removes a server". `apps/server/src/mcp-servers/routes.test.ts` for the credential going and the records staying.
- [x] **AC7:** `packages/gateway/src/mcp/mcp.test.ts`: "adds a server with a token or none, and says why it cannot" adds one address again under a second name; only the name must be its own.
- [x] **AC8:** `apps/server/src/mcp-servers/routes.test.ts` reads them back from the event log. `packages/events` types them, with no field for a credential.
- [x] **AC9:** `0005_mcp_servers.sql` adds it, for all of #156 to #163 at once. `packages/db`'s chain test applies every migration to an empty and to an upgraded Postgres 18 and compares the result with `schema.sql`.
