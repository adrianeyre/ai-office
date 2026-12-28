# Issues #279 to #281: Tool search

[The PRD](../product-requirements-document/tool-search.md). Each acceptance
criterion is named with the test that holds it. No real AI Account was
used: in the image tests a scripted Model, in each AI Provider's own
format, answers the real agent tools through the real Gateway.

Test files, for short:

- **G**: `packages/gateway/src/tool-search.test.ts`
- **F**: `packages/gateway/src/mcp/find-tools.test.ts`
- **S**: `packages/gateway/src/mcp/tool-search.test.ts`, pen tests among them
- **I**: `apps/server/src/tool-search/images.test.ts`, each agent tool in its
  real sandbox image (`pnpm sandbox:build`) with a fake MCP Server of 120
  tools; skipped where the images are not built, as in CI
- **O**: `packages/orchestrator/src/sandbox/tool-search.test.ts` and
  `mcp.test.ts`
- **R**: `apps/server/src/tool-search/routes.test.ts`
- **K**: `apps/server/src/gateway-keys/routes.test.ts`
- **W**: `apps/web/src/`: `tool-search-card.test.tsx`, `api-keys-page.test.tsx`
  and `mcp-servers/mcp-servers-page.test.tsx`

## Criteria

| Criterion | Held by |
| --- | --- |
| #279 AC1 | G "reaches an AI Account that takes it, byte for byte", "reaches one that takes Codex's, byte for byte" |
| #279 AC2 | G "goes on with an AI Account in OpenAI's format", "goes on with a Claude AI Account", "sends the tools whole to an AI Account that refuses them, from then on", and the cases of tools made whole; I "goes on with an AI Account of another format" |
| #279 AC3 | W "shows about how many tokens tools take, and how each Agent is given them"; S "lists two tools in place of 120, and all of a few"; `apps/server/src/mcp-servers/routes.test.ts` |
| #279 AC4 | G "sees none in…"; the Gateway's contract tests, unchanged |
| #280 AC1 | I "describes none of 120 tools at first, and finds and uses one", "looks its tools up too" for a Manager's session |
| #280 AC2 | I "is given a few whole, and all of them with the switch off"; S "is from a tenth of the Model's context window" |
| #280 AC3 | I, the Codex cases; [what was found](#codex-in-the-image) |
| #280 AC4 | R; W "is on at first, and is saved as it is turned off"; I "…with the switch off"; S "lets a session that began with it go on once the switch is off" |
| #280 AC5 | I "is refused a tool turned off after it was found"; S "is found only while it may be used now, and refused once it is off" |
| #280 AC6 | [Measured](#measured), and in the pull request |
| #280 AC7, #281 AC6 | [The guide](../guide/ai-gateway.md#looking-tools-up-when-there-are-many) |
| #281 AC1 | [What was found](#opencode-in-the-image); I, the opencode cases |
| #281 AC2 | F; S "says the same of a tool that is off, another caller's, or not there" |
| #281 AC3 | S "a tool used through the search", all: Ask me, screen, limit, record and redaction |
| #281 AC4 | S "the search, attacked", all |
| #281 AC5 | S "is an API key's only while the Owner has it on for that key"; K; W "has a tool's key look its MCP tools up only once it is turned on" |

## Codex in the image

Codex 0.162.1. Its settings for looking tools up (`tool_search`,
`tool_search_always_defer_mcp_tools`) are gone and change nothing. For the
Models its own catalogue says can (`codex debug models`: GPT-5.5 and later),
it looks every MCP tool up, however few there are. It does honour
`mcp_servers.<name>.omit_tools_from=["deferred"]`, which gives them whole,
so AI Office sets that below a tenth of the context window and with the
switch off. Any other Model it gives every tool whole, so those get the
Gateway's search.

## opencode in the image

opencode 1.19.0 has no tool search: all 120 tools are described with every
Model call. It has an experimental setting, off by default
(`OPENCODE_EXPERIMENTAL_CODE_MODE`), that puts one tool in their place which
runs scripts the Model writes. Tried, it still described 34 of the 120, and
the calls in a script are not seen in its stream. It is not used; the
Gateway's search is.

## Measured

The same short session (find a tool among 120, use it, finish), switch on
and off, counted as four characters a token over every Model call:

| Agent tool | On (looked up) | Off (given whole) | Less by |
| --- | --- | --- | --- |
| Claude Code | 71,728 in 3 calls | 120,028 in 2 | 40% |
| Codex, GPT-5.5 | 30,942 in 3 calls | 85,682 in 2 | 64% |
| Codex, an older Model (the Gateway's search) | 34,661 in 3 calls | 86,279 in 2 | 60% |
| opencode (the Gateway's search) | 31,986 in 3 calls | 86,595 in 2 | 63% |

Looking a tool up takes a Model call more, so a longer session saves more:
a call carries less than half on average with the switch on.
