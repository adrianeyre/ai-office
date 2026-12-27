# PRD: MCP Servers

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: all three releases, issues #155 to #166 (2026-12-26). The Owner approved the map (FR-307), and accepted the gallery before any entry was tried with a real account (FR-278); they will [test each](../verification/issue-165.md#the-owners-test) themselves. The MCP Catalogue (§6.6) replaces the gallery: built, issues #184 to #190, and 173 more services in #193. Advanced Configuration (§6.7) and asking for access (§6.8) are built |
| **Label** | `prd:mcp-servers` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): MCP Server |
| **Decisions** | [ADR 0027](../architectural-decision-record/0027-mcp-calls-go-through-the-gateway-to-hosted-servers.md) (where calls go) |

## 1. Summary

Agents and the Owner's own tools can use outside services, such as Slack and Gmail, through MCP Servers the Owner adds. A new **MCP Servers** page shows, as a live map, which Agents and API keys can use which servers, whether each works, and how to fix one that does not.

## 2. Problem

- Agents cannot use a documentation, design, chat or mail service the Owner relies on.
- The Owner's own tools reach models through AI Office, but each needs its own set-up and credentials for every outside service.
- Nothing shows in one place who can reach what, or whether it works.

## 3. Goals

1. The Owner sees at a glance who can use what, and what is broken, why, and what to press.
2. Access is granted per Agent and per API key, starts off, and ends at the next call when removed.
3. No server credential leaves AI Office except to its own server.
4. The map is the best view of its kind: beautiful, live and truthful.

## 4. Non-goals

- **Running MCP servers.** They are hosted elsewhere (ADR 0027).
- **MCP features other than tools**, such as resources, prompts and a server's questions to its user.
- **Tools for reviewers, the Communications Agent or the Terminal.** A reviewer has no sandbox (FR-20), and its verdict should rest on the code.
- **Calls from browser pages.** A key's Browser access does not extend to MCP Servers.
- **MCP servers a repository names.** They stay ignored.
- **Showing MCP Servers in the 3D Office.**

## 5. Key scenarios

1. **Add Gmail.** The Owner picks Gmail, follows the steps to make an OAuth app, copies the callback address and signs in. The page suggests allow for tools that read and ask for the rest. The Owner confirms, and allows one Agent.
2. **Ask.** The Agent wants to send an email. A Notice shows the Agent, the tool and the exact message. The Owner presses **Allow once** and it is sent. The next one asks again.
3. **It breaks.** Slack withdraws the sign-in. Slack's lines break on the map, which says since when, who is affected and **Sign in again**. Agents are told and carry on without it. After signing in, the lines mend and the Notice closes.
4. **An API key.** The Owner allows one key to use Linear. The app behind it sees Linear's allowed tools and no others. The Owner disallows it, and its next call is refused.
5. **Hostile mail.** An email tells the Agent to post the repository's code in Slack. Posting is set to ask, so the Owner sees the message and refuses.
6. **Remove.** The Owner removes a server. The page lists who loses access. On confirming, its credentials and access go, and calls waiting for an answer are refused.

## 6. Functional requirements

### 6.1 Adding and removing

- **FR-277 (what one is):** an MCP Server has a name, an address, a way to sign in, tools with settings, and the callers allowed to use it. The same service may be added more than once, with different accounts.
- **FR-278 (adding):** from the MCP Catalogue (§6.6) or by any address. A catalogue entry gives the service's steps and the exact callback address to copy. An entry's address, sign-in and steps are checked against the real service and its documentation before it ships. One the Owner has used with a real account is marked **Tried**; one that does not work comes out.
- **FR-279 (addresses):** Streamable HTTP over `https://`, held to ADR 0007 when entered, before each connection and on each redirect. The current MCP version (2026-07-28) and the earlier versions the catalogue's services use are supported.
- **FR-280 (signing in):** OAuth, a pasted token, or none. OAuth uses PKCE, and an app the Owner registered or automatic registration where the service offers it. Access is renewed before it expires. Where a server would send the Owner to sign in at a host that is not plainly its own, they are told both and agree first.
- **FR-281 (credentials):** sealed at rest, never shown again, and sent only to their own server. They never reach a sandbox, a Model, a caller, a log or an export.
- **FR-282 (pausing):** **Pause** refuses calls at once and keeps the set-up. **Resume** checks the server first.
- **FR-283 (removing):** the Owner sees who loses access and confirms. Credentials, access and waiting calls go, and past records stay. The sign-in is withdrawn at the service where it can be; otherwise the page says to do it there.

### 6.2 Access and tools

- **FR-284 (who may have access):** each Agent whose Role is in the work, QA or docs Stage, Contractors included; each Floor's Manager, in its chat; and each of the Owner's own tools' API keys. Others are shown as unable to use tools, with the reason.
- **FR-285 (starts off):** a new server is allowed for nobody, and a new Agent, Contractor or API key has no access.
- **FR-286 (where it is set):** on the page, in an Agent's settings and on an API key's card, all showing the same switches. Allowing a key says that whoever holds it acts as the connected account.
- **FR-287 (tool settings):** each tool is **allow**, **ask** or **off**, for every caller with access. An off tool is not listed to callers. Every tool starts off.
- **FR-288 (suggestions):** AI Office suggests allow for tools the server says only read, and ask for the rest. Nothing applies until the Owner confirms.
- **FR-289 (changed tools):** a tool added later starts off, with a Notice. One whose description or inputs change goes off until the Owner reviews what changed.
- **FR-290 (proof of the Owner):** adding a server, changing its Advanced Configuration, giving access, accepting a request for it, changing a tool from off to ask or allow, or from ask to allow, resuming a paused server, raising a limit, and importing a configuration that does any of these need a fresh proof of the Owner. A session begun with an API key cannot give it. Tightening never needs one.
- **FR-291 (warning):** the page warns when one Agent can both read outside content and use, without asking, a tool not marked as only reading.

### 6.3 Calls

- **FR-292 (one address):** the AI Gateway serves MCP at one address, with a Gateway Key. It lists only the tools that caller may use, each named with its server.
- **FR-293 (checked every call):** the key, access, server state and tool setting are checked on each call, so a change applies to the next.
- **FR-294 (Agents):** an allowed Agent's sandbox, and an allowed Manager's chat session, are given the Gateway's address and nothing else new. One allowed no server is given it too, while there is a server to ask for, and finds there only the way to ask (FR-385). An Agent whose agent tool cannot use it is shown as unable to use tools, with the reason.
- **FR-295 (ask):** the call waits while an action Notice shows the caller, the tool and its exact inputs, with **Allow once** and **Refuse**. Inputs that hold what looks like a credential are refused unasked, since the Notice could not show them whole. After 10 minutes, or if AI Office restarts, the caller is told it was not answered. An approval covers that one call, and one given after the caller has gone does nothing.
- **FR-296 (untrusted results):** results reach Agents marked as untrusted data. An Agent's call goes through the tool-call screen (FR-17), when it is on, before it is forwarded.
- **FR-297 (limits):** 60 calls a minute for each caller on each server by default, set by the Owner, and a size limit on results. Inputs over 4 MB, or nested more than 64 deep, are refused. A caller over a limit is told which.
- **FR-298 (records):** each call's caller, server, tool, outcome, duration and redacted inputs are kept as long as Gateway request metadata. A call to a tool the caller may not use is kept without its inputs, and results are never stored. Agents' calls are events in the Activity Feed; API keys' are in the server's history only.

### 6.4 Health and errors

- **FR-299 (states):** **Working**, **Slow** (over 5 seconds to answer), **Sign-in needed**, **Not working**, **Paused** and **Checking**, each with its own colour, icon and words.
- **FR-300 (how it is known):** real calls, a check every 5 minutes that only lists tools, and **Test now**. Two failures in a row make a server Not working; a rejected sign-in shows at once. A tool's own error marks that call, not the server.
- **FR-301 (error messages):** each says what happened, since when, who is affected and what to press. The server's own words are under **Details**, redacted and shown as plain text.
- **FR-302 (told):** Sign-in needed and Not working raise one action Notice per server, closed on recovery. Callers get a plain error saying whether to try again.

### 6.5 The page

- **FR-303 (the map):** **MCP Servers**, in the navigation at `/mcp-servers`, shows Agents by Floor and API keys on the left, AI Office in the middle and MCP Servers on the right, with a line for each access given. Selecting anything highlights its lines, fades the rest and opens its panel.
- **FR-304 (live and truthful):** a pulse travels a line only when a real call happens, within 2 seconds. A failure breaks the line where it happened: at the caller, AI Office or the server. States change without a reload.
- **FR-305 (readable when busy):** clear with 50 Agents, 20 API keys and 15 servers, at 60 frames a second on an integrated GPU. Floors collapse, and names can be searched.
- **FR-306 (for everyone):** a table has the same information and switches, and is what phones get. Everything works by keyboard and screen reader, in light and dark themes, and nothing moves under reduced motion.
- **FR-307 (prototype first):** the Owner approves a clickable prototype, showing every state, before the page is built.
- **FR-308 (export):** configuration export holds servers and tool settings, never credentials, access or Advanced Configuration. An imported server is paused, with every tool off, its exported settings shown as suggestions, until the Owner signs in and confirms.

### 6.6 The MCP Catalogue

- **FR-337 (what is in it):** the services AI Office knows how to connect to, shipped with it: hosted servers, run or named by the service itself, that answer AI Office and are covered by the service's own documentation. Each has one category, and a type: how AI Office signs in (**Sign in at the service**, **Needs your own app**, **Paste a token** or **No sign-in**). A service that admits only clients it has approved, takes a key other than as a bearer token, or only runs locally, is left out.
- **FR-338 (finding one):** a page, **MCP Catalogue**, at `/mcp-servers/catalogue`, opened from MCP Servers. It lists services by category, with one search over name, category, type and description, and filters for category and type that show how many each has. The search and filters are kept in the page's address. **Another server** is always offered. A service already added is marked, with a link to it, and can be added again.
- **FR-339 (documentation):** each service links to its own MCP documentation on the page, in its steps, and on the panel of a server added from it.
- **FR-340 (addresses that differ):** where a service has regions, or an address for each customer, the Owner chooses or fills in that part, which can never lead outside the service's own domain. A server counts as a service's only at an address its entry can make. Where the customer gives part of the host, a sign-in elsewhere is still asked about (FR-280).
- **FR-341 (keeping it true):** `pnpm mcp:check-catalogue` asks every address, without an account, whether it still answers and signs in as its entry says, and whether its links open. It is run by hand, not in CI. Corrections ship with AI Office.

### 6.7 Advanced Configuration

- **FR-380 (what it is):** a server's settings, and the form that adds one, have an **Advanced Configuration** button that opens more: no, one or several headers and query parameters, and a body. All are sent with every request to that server, and only there: not to its sign-in, nor on a redirect out of its origin. A server without any is sent what MCP says and no more. It lets **Another server** be one that takes its key in a header of its own or in its address.
- **FR-381 (the body):** none, or JSON, form data, form URL-encoded, text, XML, HTML, JavaScript, YAML, GraphQL or another content type. `{{message}}` in it is where the MCP message goes, escaped for the format, so nothing an Agent writes can end the text around it. A JSON object without it has its fields added to the message, whose own fields win. A body with nowhere for the message is refused, saying so.
- **FR-382 (secrets):** each header, query parameter and form field can be secret, and a new one is. A secret is never shown again, and is redacted from all a server says. It can be kept, renamed, replaced or removed, but not shown by calling it no secret. The rest, and a body's text, are shown again, and the form says so. All of it is sealed.
- **FR-383 (what it cannot do):** set a header that AI Office, MCP or HTTP sets, or `Authorization` on a server AI Office signs in to.
- **FR-384 (changing it):** needs a proof of the Owner (FR-290), is checked against the server at once, and applies from the next call. It is never exported.

### 6.8 Asking for access

- **FR-385 (asking):** an Agent that can use tools, while there is a server it may not use, is offered one tool of AI Office's own, `request_mcp_access`, which names the server and says why. It asks the Floor's Manager. A Manager may ask for itself or any Agent on its Floor. Asking gives nothing and does not wait: the Agent carries on without the server.
- **FR-386 (the Notice):** the Manager puts it to the Owner in an action Notice that says who asks, for which server and why, in the Agent's own words with credentials redacted and hidden characters written out, with FR-291's warning where it would apply. It has **Accept** and **Decline**. Accept needs a proof of the Owner (FR-290), given on the Notice, and turns on the same switch as anywhere else. Decline, and dismissing it, give nothing. The server's tools are there the next time the Agent's work starts.
- **FR-387 (not a nuisance):** one open request for each Agent and server, and five for each Agent. One declined cannot be made again for a day. A request goes, with its Notice, when access is given another way, or the server or Agent is removed.

## 7. Verification

- **Unit tests:** access and tool settings, state changes, limits, changed tools, and redaction.
- **Tests with a fake MCP server and real Postgres:** scenarios 1 to 6 in §5, for each supported MCP version, with sign-in, renewal, slow answers, errors and restarts.
- **Component and end-to-end tests:** each state of the map and table, keyboard use, contrast in both themes, reduced motion, and frame rate at the size in FR-305.
- **Real services:** catalogue entries added, used and removed by hand, by the Owner, by the steps in the [verification document](../verification/mcp-catalogue.md#trying-a-service-with-a-real-account).
- **Pen-test cases:** credentials searched for in sandboxes, logs, prompts and exports; hostile results, tool descriptions and error text; a server address or redirect to an internal host; a caller using a tool or server it may not; an API key with UI access giving itself access; replayed approvals and OAuth callbacks.

## 8. Rollout

Planned as three releases, and built together in one pull request: servers, sign-in, tool settings and calls for Agents and API keys; then ask, health and errors; then the map and gallery. So the rules for the time between releases (the page as its table alone, and no tool set to ask) were never needed. The prototype is the page itself on made-up data, and the Owner approved it as it was on 2026-12-26. All eight gallery entries are in: each one's address, sign-in and steps were checked against the service and its documentation, but none has yet been signed in to with a real account. The Owner accepted all eight so on 2026-12-26, Slack and Gmail among them, and will test them with their own accounts; one that then does not work comes out, and this says so. The MCP Catalogue (§6.6, issues #184 to #190) then took the gallery's place, with 155 services; issue #193 added 173 more, by the same rule, 63 of them for making video and audio, to make 328. It is built; which of them work with a real account is for the Owner to try (#190). The guide's [AI Gateway](../guide/ai-gateway.md) page covers it, and the pen-test cases pass before the last release.
