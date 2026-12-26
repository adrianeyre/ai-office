# Issue #166: Pen-test MCP Servers — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was done

A reviewer that did not write the code attacked the finished feature. What it
found, and what it could not try, is in
[the assessment](../pen-testing/assessments/M1.md).

## Acceptance criteria

- [x] **AC1:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "never lets a server's credential back out, whatever it echoes", "M1-4" and "M1-10". `packages/orchestrator/src/sandbox/mcp.test.ts` shows a sandbox is given the Gateway's address and no credential of a server's.
- [x] **AC2:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "shows a server's text as text, never as markup, with what cannot be seen written out (pen-test)". `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "cannot pass its words off as AI Office's, or end the untrusted part", "cannot turn a tool on, or keep one on that it changed", "M1-11".
- [x] **AC3:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "sends no code out because an email said to, unless the Owner allows it". No Model was used: the test's Agent does as the email says.
- [x] **AC4:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "is told the same of a tool that is off, not its own, or not there", "gets nothing through once its access has gone, however fast it calls", "M1-5". The Gateway's MCP address keeps no session to reuse.
- [x] **AC5:** `packages/gateway/src/mcp/mcp.pen-test.test.ts`: "cannot be at an internal address, by form, name or redirect", "cannot send the sign-in to an internal address".
- [x] **AC6:** `apps/server/src/mcp-servers/routes.test.ts`: "asks for a proof of the Owner before loosening anything, and never for tightening", "refuses an API key's session all that needs a proof, and allowing a call (pen-test)", "imports a server paused, off and allowed for nobody (pen-test)".
- [x] **AC7:** Fourteen findings, filed as [#167](https://github.com/adrianeyre/ai-office/issues/167) to [#180](https://github.com/adrianeyre/ai-office/issues/180) and fixed here. Two steps of the runbook differ: each fix is in the same pull request as its finding, so there are no `it.fails` and no separate remediation issues; and triage, which is the Owner's alone, is still to do.
