# Issue #165: The gallery, and export — verification

Part of [#148](https://github.com/adrianeyre/ai-office/issues/148). The checks' output, for every issue of
MCP Servers, is in [`mcp-servers.md`](mcp-servers.md).

## What was built

`packages/shared/src/mcp-gallery.ts` is the gallery, as data.

## Acceptance criteria

- [x] **AC1:** `apps/web/src/mcp-servers/mcp-servers-page.test.tsx`: "adds from the gallery, showing the steps, the scopes and the callback address".
- [ ] **AC2:** **Not met: it needs real accounts, which are the Owner's.** What could be checked without one is [below](#the-real-services). No entry was found not to work, so none is left out. The PRD's status says this is still to do.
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

**Still to do, for each:** add it, sign in, call a tool from an allowed
Agent and an allowed key, see both refused once not allowed, and remove it.
Slack takes only an `https://` callback address, so AI Office must be
reached at one.
