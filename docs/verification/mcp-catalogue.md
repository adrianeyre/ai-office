# The MCP Catalogue (#184): the checks

For issues #185 to #190, and #193, which added 173 services. The services are in
`packages/shared/src/mcp-catalogue.ts`, each with its documentation.

## The real services

On 2026-12-26, `pnpm mcp:check-catalogue` asked all 328 with AI Office's own
client and sign-in discovery, with no account and registering nothing:

- **326 answered as their entries say:** they listed tools to anyone, or
  refused and said where to sign in, and whether they register AI Office
  themselves.
- **Regions:** a service with regions is asked at its first. For those added
  in #193, every other region was asked too, and answered the same.
- **2 could not be asked:** Snowflake and n8n Cloud are at an address of each
  customer's own. Theirs are from the services' documentation.
- **No link was gone.** The documentation of Otter.ai, Coda, Apollo.io and
  Syllaby turns scripts away (403), so open those in a browser.

This does not show that a service lets AI Office sign in. Some check who is
asking only when it registers or signs in, which was not tried.

## Left out, and why

| Service | Why |
| --- | --- |
| Square, Intercom, Figma, Gamma, Vercel, Guru, Ramp | They admit only clients, or callback addresses, they have approved |
| Canva, Contentful, Semgrep, Algolia, Egnyte, Help Scout, Pipedrive, Teamwork, SurveyMonkey, Xero, CircleCI, PandaDoc, Outreach, Convex | No page of their own documentation was found that gives the address |
| Wise, Chargebee, Checkly, SonarQube, Dovetail, Kagi, ElevenLabs, Wrike | They do not register AI Office by themselves, and no documented way to make an app for it was found |
| Browserbase, Linkup | They take a key in a header or address of their own, or could not be asked in a version AI Office speaks |
| WordPress.com | Its address, 192.0.78.0/24, is refused as an internal one: the guard refuses all of 192.0.0.0/16, though only 192.0.0.0/24 is meant |
| Qonto, AppsFlyer | Their documentation names the clients they connect to. Qonto takes another only once an administrator there adds its callback address |
| VEED, D-ID, Artlist, Stability AI, WellSaid, MusicGPT, getimg.ai, Crayo, ShortGenius, PiAPI, Editframe, SoundGen, Tunee | For making video and audio. No page of their own documentation was found that gives an address AI Office can sign in to |
| Pika, FLORA, Resemble AI, Rime, Mirage, Layer, Novita AI, Wubble | For making video and audio. They list their tools to anyone, and whether using one needs a sign-in was not tried |
| Jellypod | For making audio. The sign-in address it gives is not an address |
| Cortex | Its documentation gives a different address from the one that answered |
| MongoDB, Elastic, Loops, Nango, ngrok, Softr, Plainly, Atlabs, Gradium, Segmind, Rendi, Spreaker, Abyssale | They do not register AI Office by themselves, and how to make an app for it was not looked into |
| Gong, Glean, Databricks, Shopify | They need an integration, tenant address or profile AI Office cannot yet describe |

Any of them can still be tried with **Another server**.

For #193, each documentation page was also opened, and gives the address its
entry has. For some services that page is their own page about their MCP
server, with how to connect to it, as they have no other.

ElevenLabs is still left out: its hosted server does not register AI Office by
itself. The public list of MCP servers also has several hundred small tools for
making video and audio. Those were not looked into one by one.

## Trying a service with a real account

1. **Add it** from the MCP Catalogue, by its steps, and sign in. It should
   say **Working** and list its tools, all off.
2. **Allow** one tool that only reads, and one Agent or API key. Have it use
   the tool: a pulse goes along its line.
3. **Remove it**, and withdraw the sign-in at the service where the page
   says to.

Where it works, give its entry `tried` with the date, and the page marks it.
Where it does not, take it out and add it to the table above.

| Service | Tried | Result |
| --- | --- | --- |
| None yet | | |

## What was run

For #193, on 2026-12-26, on macOS, with `main` at `7b74fed` merged:

| Check | Result |
| --- | --- |
| `pnpm mcp:check-catalogue` | 328 checked, 0 not as the catalogue says |
| `pnpm typecheck` | Passes |
| ESLint and Prettier on this branch's files | Pass |
| `e2e/tests/mcp-servers.spec.ts` | 4 passed |
| `pnpm test`, all but the image build (`deployment`), in four parts | 9,010 passed, 33 failed and 22 skipped, on a busy machine. Run again with less at once, or with the clock at UTC, all but 2 of the 33 passed |
| The 2 left: one in `merge-loop.test.ts`, one in `previews.test.ts` | Time out on this Mac, and do the same on `main` without this work. They pass in CI |

For #185 to #190:

On 2026-12-26, on macOS:

| Check | Result |
| --- | --- |
| `pnpm typecheck`, with `main` at `168b143` merged | Passes |
| ESLint and Prettier on this branch's files, after that merge | Pass |
| Catalogue, address check and sign-in tests (`packages/shared`, `packages/gateway`) | 167 passed, before that merge |
| MCP pages' tests (`apps/web/src/mcp-servers`) | Passed, before that merge |
| `pnpm test`, whole | Not finished: stopped when `main` was merged part-way |
| `e2e/tests/mcp-servers.spec.ts`, which covers the page in a browser | Not run to a result: left to CI |
| `e2e/tests/accessibility.spec.ts` | 5 passed. Setup and sign-in timed out while closing, on a busy machine. One more failed after `main` was merged under it. Not run again: left to CI |
