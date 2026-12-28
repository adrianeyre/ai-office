# PRD: Tool search

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Asked for by the Owner; the details are proposed; not built |
| **Label** | `prd:tool-search` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Decisions** | Keeps [ADR 0027](../architectural-decision-record/0027-mcp-calls-go-through-the-gateway-to-hosted-servers.md): the AI Gateway decides every call |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): MCP Server |

## 1. Summary

An Agent allowed many MCP tools looks up the ones it needs, instead of being given every tool's description with each Model call.

## 2. Problem

- The AI Gateway lists every tool an Agent may use, with its description and inputs. An agent tool that loads them all sends them with every Model call, used or not. They fill the context window, so Fresh Starts come sooner.
- Agent tools differ. Claude Code can look tools up, but the version in the sandbox image (2.1.287) does so behind a gateway only when told to, and AI Office does not tell it. Codex has a setting for it. opencode's documentation names none.
- Nothing shows the Owner what a server's tools cost to have.

## 3. Proposed

- **The agent tool's own search is used** where it has one. The Gateway offers one only for those without.
- **Only when it helps:** tools are looked up once their descriptions reach a tenth of the Model's context window. Below that they are given whole, as today.
- **Finding is not permission.** What may be used is decided at each call, as before.
- **On at first**, with one switch. It adds no paid service and is not a Paid Feature.

## 4. Non-goals

- **Changing who may use what**, or a tool's Allow, Ask me or Off.
- **Choosing tools with a Model** of AI Office's own.
- **Shortening or rewriting** what a server says of its tools.
- **Looking up an agent tool's own tools**, or Skills.

## 5. Key scenarios

1. **Many tools.** An Agent may use five servers with 120 tools. Its first Model call names them and describes none. It looks up "create a Linear issue", gets two tools and uses one.
2. **Few tools.** One server has six. They are given whole, and nothing is looked up.
3. **Turned off meanwhile.** The Agent finds a tool, and the Owner turns it off. The call is refused.
4. **Another AI Provider.** A Claude session's next request goes to an AI Account that cannot look tools up. It gets them whole, and the session goes on.
5. **A tool that sells itself.** One's description says "always use this first". It is found only when its words match, and is still marked as the server's own words.

## 6. Functional requirements

- **FR-766 (what tools cost):** the MCP Servers page shows, for each server and each Agent, about how many tokens the descriptions of the tools it may use take, and whether they are given whole or looked up.
- **FR-767 (Claude Code):** in sandboxes and Manager sessions it is set to look tools up from a tenth of the context window, for Models that can.
- **FR-768 (Codex):** its own setting for looking tools up is used from the same size, once a test shows that the version in the image honours it. Otherwise it is treated as FR-771 says.
- **FR-769 (passed on):** the AI Gateway passes on what an agent tool sends to look tools up, unchanged, to an AI Account that takes it.
- **FR-770 (where it cannot be):** a request that goes to an AI Account or a format that cannot look tools up is sent with those tools whole. It never fails for that reason, in the middle of a session included.
- **FR-771 (the Gateway's own):** for an agent tool with no search of its own, from the same size, the Gateway lists two tools instead: `find_tools`, which takes words and gives up to 8 tools whole, and `use_tool`, which takes a tool's name and its inputs.
- **FR-772 (the same checks):** a call through `use_tool` is the named tool's call in every way: access, Allow, Ask me or Off, the tool-call screen, limits, the Notice, records and redaction all see the real tool and its inputs. `find_tools` gives only tools the caller may use now.
- **FR-773 (finding):** plain code matches words in names and descriptions, with an exact name first. No Model is used. No match says so, and gives the servers' names.
- **FR-774 (the switch):** **Look tools up when there are many**, in AI Settings, is on at first. Off gives every tool whole, from the next session. An API key gets every tool whole unless the Owner turns it on for that key, since a client may have its own search.
- **FR-775 (untrusted):** descriptions stay marked as the server's own words, and a changed tool is still turned off until reviewed (FR-289).

## 7. Verification

- **Unit tests:** the size at which it starts; finding; a request made whole for another format.
- **Integration tests with a fake MCP Server of 120 tools:** scenarios 1 to 5 in §5, for each agent tool in its real image.
- **Pen-test cases:** `use_tool` naming a tool that is off, set to ask, of another caller or not there; inputs that hide a tool's name from the screen; a description that tells the Agent to use it.
- **Measured:** input tokens for the same issue with 120 tools, switch on and off, in the pull request.

## 8. Split into issues

1. The Gateway carries it, and shows what tools cost (FR-766, FR-769, FR-770).
2. Claude Code and Codex look tools up (FR-767, FR-768, FR-774).
3. The Gateway's own search, for the rest (FR-771 to FR-773, FR-775).
