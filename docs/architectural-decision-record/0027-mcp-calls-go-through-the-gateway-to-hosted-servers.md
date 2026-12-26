# MCP calls go through the AI Gateway, to servers hosted elsewhere, with one sign-in per server

The Owner wants Agents, and their own tools holding a Gateway Key, to use outside services such as Slack and Gmail through MCP. That reopens what a sandbox reaches (ADR 0008), and gives text an attacker wrote a way to act on the Owner's accounts. So **callers reach MCP Servers only through one address on the AI Gateway, with the Gateway Key they already hold; AI Office checks access, adds the server's credential, forwards the call and records it. An MCP Server is always hosted elsewhere and reached by URL; AI Office never runs one. Each has one sign-in, shared by every caller the Owner allows.** Access is on or off per caller and server, and each tool is allow, ask or off for every caller. Everything starts off.

## Considered Options

- **Give the sandbox the server's address and credential**: the least to build, but an injected Agent could take the credential away, removing access would mean replacing it, and every server would be another host a sandbox reaches.
- **Run local servers in containers as well**: opens up many more servers, but runs third-party code beside the Owner's credentials, each needing a network, limits and updates of its own. It can be added later behind the same Gateway address.
- **A sign-in for each caller**: the service's own records would name the caller, but every Agent would need an account at every service. A service can be added twice, with different accounts, where that matters.
- **Allow, ask or off for each tool and each Agent** (the first outline): the finest control, but hundreds of switches, which nobody reviews.
- **One Gateway address, hosted servers, one sign-in each, access by caller and settings by tool** (chosen).

## Consequences

- Sandboxes reach no new host: the relay already forwards the Gateway. No server credential reaches a sandbox, a Model, a log or an export, and a Gateway Key is never sent to a server.
- Gateway Keys are no longer only for calling models (FR-46). A key with no access to any MCP Server behaves as before.
- **Whoever holds an allowed API key acts as the Owner's account at that service**, so the page says so when a key is allowed. Browser access (ADR 0013) does not extend to MCP Servers.
- A server's address is one the Owner gives, so ADR 0007 applies to it, to its sign-in addresses and to every redirect.
- Adding a server, giving access and loosening a tool need a fresh proof of the Owner, so a stolen session, or an API key with UI access, cannot grant itself the Owner's mail.
- A tool's results are untrusted, and marking them so does not make them safe. An Agent that reads outside content and can send without asking can be made to leak a private repository. "Ask" on tools that change or send is the safeguard, and the Owner can turn it off.
- A server says which of its tools only read, and may be wrong or lie, so that only shapes the suggested settings. A tool whose description or inputs change goes off until the Owner reviews it.
- Servers that only run locally cannot be used unless the Owner hosts them, on a host listed in `ALLOWED_INTERNAL_HOSTS` if it is internal.
