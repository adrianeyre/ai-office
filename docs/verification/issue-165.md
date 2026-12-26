# Issue #165: The gallery, and export — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

`packages/shared/src/mcp-gallery.ts` is the gallery, as data.

## Acceptance criteria

- [x] **AC1:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "adds from the gallery, showing the steps, the scopes and the callback address".
- [ ] **AC2:** **Accepted by the Owner on 2026-12-26 without being met.** No entry has been signed in to with a real account. The Owner keeps all eight and will [test them](#the-owners-test) with their own accounts. What was checked without one is [below](#the-real-services). No entry was found not to work, so none is left out. The PRD says so.
- [x] **AC3:** Each entry has the service's own documentation and the date its steps were checked, 2026-12-26.
- [x] **AC4:** **Another server**. `e2e/tests/mcp-servers.spec.ts` adds both its servers so.
- [x] **AC5:** No logo is used: each service has a plain symbol from the icon set the app already has, so there is nothing to list.
- [x] **AC6:** `apps/server/src/mcp-servers/routes.test.ts`: "imports a server paused, off and allowed for nobody (pen-test)".

## The real services

On 2026-12-26 AI Office's own client and its own sign-in discovery were run
against each real address, with no account and registering nothing:

| Service | Its answer | Sign-in found | Registers AI Office itself |
| --- | --- | --- | --- |
| Slack | Refused, as it should be | `slack.com/oauth/v2_user/authorize` | No |
| Gmail | 30 tools, 7 only reading, in 2026-07-28 | `accounts.google.com` | No |
| Google Drive | 18 tools, 9 only reading, in 2026-07-28 | `accounts.google.com` | No |
| Google Calendar | 9 tools, 5 only reading, in 2026-07-28 | `accounts.google.com` | No |
| GitHub | Refused, as it should be | (a token is used) | No |
| Notion | Refused, as it should be | `mcp.notion.com/authorize` | Yes |
| Linear | Refused, as it should be | `mcp.linear.app/authorize` | Yes |
| Atlassian | Refused, as it should be | `auth.atlassian.com/authorize` | Yes |

Each matches the gallery's address and way to sign in. Google lists its
tools to anyone, so a check alone does not show that a Google sign-in has
ended: a refused renewal, or the next call, does.

## The Owner's test

Not yet done for any of the eight. For each service:

1. **Add it** from the gallery, following its steps, and sign in. It should
   say **Working** and list its tools, all off.
2. **Set its tools.** Allow one that only reads. Set one that sends or
   changes to **Ask me**.
3. **Allow** one Agent and one API key. Have each use the reading tool: a
   pulse goes along its line.
4. **Ask.** Have one use the other tool. The Notice shows its exact inputs.
   **Refuse** it, then ask again and **Allow once**.
5. **Take access away** from both. The next call of each is refused.
6. **Remove it.** Where the page says so, withdraw the sign-in at the
   service too.

Slack takes only an `https://` callback address, so AI Office must be
reached at one. Slack and Gmail are also what #148 AC3 asks for.

One that does not work comes out of the gallery, with a new issue, and the
PRD's rollout says so. Any address can still be added without it.

| Service | Tested | Result |
| --- | --- | --- |
| Slack | Not yet | |
| Gmail | Not yet | |
| Google Drive | Not yet | |
| Google Calendar | Not yet | |
| GitHub | Not yet | |
| Notion | Not yet | |
| Linear | Not yet | |
| Atlassian | Not yet | |
