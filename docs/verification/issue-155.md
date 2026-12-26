# Issue #155: The map prototype — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

The prototype is the real page (`apps/web/src/mcp-servers/`) on a made-up office kept in the browser (`apps/web/src/testing/`), with a bar to play calls. So what the Owner approves is what ships. It is built on its own, by `vite.prototype.config.ts`, into a folder Git ignores, and never into the app. Run it with `pnpm --filter @ai-office/web prototype:serve`, at <http://127.0.0.1:3051>.

## Acceptance criteria

- [x] **AC1:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "highlights what is chosen…" counts one line for each access given. Pictures in [`art-direction.md`](../reference/art-direction.md#the-mcp-servers-map).
- [x] **AC2:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "shows each state with its own icon, colour and words" checks six different icons and six different colours.
- [x] **AC3:** `e2e/prototype/mcp-map.spec.ts`: "breaks at the place a failure is played, and mends", at the caller, AI Office and the server in turn.
- [x] **AC4:** `e2e/prototype/mcp-map.spec.ts`: "stays readable at that size", with exactly 50 Agents, 20 API keys and 15 servers. `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "finds names, collapses Floors…".
- [x] **AC5:** `e2e/tests/mcp-servers.spec.ts`: axe in both themes, by keyboard, at 390 px as the table, and under reduced motion.
- [x] **AC6:** The Owner approved it as it is on 2026-12-26, with the prototype running for them to try, and it is said in the issue. The [art direction](../reference/art-direction.md#the-mcp-servers-map) records what was approved, with screenshots.
