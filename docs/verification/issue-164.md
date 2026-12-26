# Issue #164: The live map — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

`mcp-map.tsx` draws what `map-layout.ts` lays out; `mcp-table.tsx` is the same as a table.

## Acceptance criteria

- [x] **AC1:** The Owner approved the prototype on 2026-12-26 (#155 AC6), and took that as the check of this page too. The two are the same code, so they cannot differ in themselves.
- [x] **AC2:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx` and `e2e/tests/mcp-servers.spec.ts`: as many lines as accesses, after giving and after taking.
- [x] **AC3:** `e2e/tests/mcp-servers.spec.ts`: for each of four callers, a pulse on its own line within 2 seconds of a real call. `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "moves a pulse along a line only for a real call".
- [x] **AC4:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "breaks a line where the call failed, with its error a click away, and mends it live". `e2e/tests/mcp-servers.spec.ts` with a real failure.
- [x] **AC5:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "highlights what is chosen, fades the rest and opens its panel".
- [x] **AC6:** See [the frame rate](#the-frame-rate).
- [x] **AC7:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "gives a phone the table, with the same panels and switches".
- [x] **AC8:** `e2e/tests/mcp-servers.spec.ts`: axe finds nothing serious or critical on seven states of the page in each theme. `theme-contrast.test.ts` checks each colour. It found two faults, now fixed: a node's spoken name did not hold its visible text, and Escape did nothing once a pressed button had gone.
- [x] **AC9:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "explains itself and offers to add one when there are none".
- [x] **AC10:** [The guide](../guide/ai-gateway.md#mcp-servers), working and with an error.

## The frame rate

`pnpm --filter @ai-office/e2e prototype`, on an Apple M5 Max's integrated
GPU, at 1440 by 900, with 50 Agents, 20 API keys, 15 servers and 252
lines. For 10 seconds, 20 calls started each second, up to 38 pulses moved
at once, and another server was chosen every second:

| | Frames a second | Middle frame | 99th percentile | Frames over 34 ms |
| --- | --- | --- | --- | --- |
| On the GPU | 60.0 | 16.7 ms | 16.8 ms | 0 of 601 |

That GPU is faster than most integrated ones. So the same was run with no
GPU at all and the processor slowed four times: 60.2 frames a second, the
longest frame 33 ms, the page's thread 23% busy.
