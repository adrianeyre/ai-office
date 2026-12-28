# A signed webhook may start a Hook, and nothing else

The Owner wants something that happens in another service to start work on a Floor. That needs an address anyone can post to, carrying text that anyone may have written. ADR 0032 turned webhooks down for Production Errors for that reason. So **a webhook signed with its Hook's own secret may start that Hook: one Skill, one Model call, no tools. Its answer is shown to the Owner and never acted on.** ([PRD](../product-requirements-document/webhook-hooks.md), FR-747 to FR-756.)

## Considered Options

- **Ask each service on a schedule**, as Production Watch does: no new way in, but AI Office would need a reader for every service, and most have none that fits.
- **Let a webhook start a Goal or file an issue**: more useful, but a stranger's text in another service could then start work, or be posted where others read it.
- **A secret in the address, with no signature**: works with every service, but addresses end up in logs, and the body could be changed on its way.
- **A signature, and only a Hook** (chosen).

## Consequences

- The worst that hostile text can do is spend up to the Hook's limit and put a misleading answer in front of the Owner, marked with where it came from.
- A service that cannot sign with HMAC-SHA256 cannot be used directly.
- AI Office must be reachable by the sender. Nothing changes for one that is not.
- ADR 0032 stands: Production Errors are read on a schedule, because they become issues.
- ADR 0016 stands: only the Owner makes a Hook, and what a run says is never acted on.
- A webhook that files an issue or starts work needs a new ADR.
