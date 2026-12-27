# Issues #167 to #180: what the pen-test of MCP Servers found

The fourteen findings of [M1](../pen-testing/assessments/M1.md). Each was
fixed in #181 (`8eacb20`), before these issues were worked. They were then
retested, and five were fixed further (`a765fb7`). What was left of those five
is in [the assessment](../pen-testing/assessments/M1.md#retest).

## Each issue

An issue here asks for its fix, and for its probe test to pass with it. The
tests are in `packages/gateway/src/mcp/mcp.pen-test.test.ts`, named with the
finding's ID, unless another file is given.

| Issue | Finding | Fixed | Also held to by |
| --- | --- | --- | --- |
| #167 | M1-1 | [x] and further | `packages/shared/src/redact.test.ts`, the two M1-1 cases |
| #168 | M1-2 | [x] | `redact.test.ts`: "removes many long values, in every form (M1-2)" |
| #169 | M1-3 | [x] | `apps/server/src/mcp-servers/routes.test.ts`: "imports a server paused, off and allowed for nobody (pen-test)"; `apps/web/src/configuration-card.test.tsx`: "asks for a proof before it adds an MCP Server (pen-test)"; `mcp-servers-page.test.tsx`: "says which host a token goes to, and asks before a sign-in elsewhere (pen-test)" |
| #170 | M1-4 | [x] and further | |
| #171 | M1-5 | [x] | |
| #172 | M1-6 | [x] | `routes.test.ts`: "asks for a proof of the Owner before loosening anything, and never for tightening" |
| #173 | M1-7 | [x] | |
| #174 | M1-8 | [x] and further | `mcp-servers-page.test.tsx`: "shows a server's text as text, never as markup, with what cannot be seen written out (pen-test)" |
| #175 | M1-9 | [x] | |
| #176 | M1-10 | [x] and further | |
| #177 | M1-11 | [x] and further | |
| #178 | M1-12 | [x] | |
| #179 | M1-13 | [x] | `mcp-servers-page.test.tsx`, as for M1-3 |
| #180 | M1-14 | [x] | |

## The runbook

- The retest is in the assessment, [the index](../pen-testing/README.md) and
  [the PRD's register](../product-requirements-document/pen-testing.md#findings-beyond-the-register).
- The severities are those the review claimed. Triage is the Owner's alone, and
  no comment on an issue records it.
- The retest was an AI reviewer's too, not a person's or an outside firm's.

## The checks

Run on 2026-12-26 on Linux (Node 26.15.1), on a machine busy with other work,
with `main` merged at `7b74fed` (2.10.0), which holds the MCP Catalogue.

| Check | Result |
| --- | --- |
| `pnpm lint`, `pnpm typecheck`, `pnpm build` | Pass |
| `pnpm test` | 9,142 passed, 19 failed, 26 skipped: see below |
| `e2e/tests/mcp-servers.spec.ts` | Pass in CI. Not shown here: in this machine's browser every test stops at the sign-in page, those of `sign-in.spec.ts` too |
| CI, on `f9a6e1b` | Every job passes ([run 52020402726](https://github.com/adrianeyre/ai-office/actions/runs/52020402726)) |

Of the 19, none is in the tests of MCP Servers:

- **Five fail on `main` too**, as its CI does at `c2c75a6`, where features merged
  the same day met. A Skill's past version has a "restore" route, which a
  Backups test took for a Backup's, and the glossary now avoids "registry",
  which two Floor Templates use of packages. The browser test of the MCP
  Catalogue also fails there: "Search" names three things on its page, and a later
  step looked for Datadog under a search that rightly leaves it out. All are put
  right, here and on `main` alike.
- **The other fourteen** passed when their files were run again, but for one
  case of `fact-finding-scenario.test.ts`, which passed the time after. Most had
  timed out.

With those put right, a second full run here gave 9,157 passed and 4 failed
(`design-loop`, `fact-finding-scenario`, `role-review.pen-test` and
`sandbox/runner`). All four pass in CI.

`main` was merged again at `3234940` (2.11.0). Lint, types and the 1,184 tests of
what the merge touches pass on it, and the catalogue's new services keep to the
two rules below.

The MCP Catalogue changed two rules these fixes rest on, and both still hold.
A server has a service's mark only at an address the catalogue's entry can make
(M1-3). A sign-in on another host goes unsaid only where the catalogue names
every host the service can be at (M1-13).
