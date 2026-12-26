# Previews are served from a domain of their own

A Preview runs a pull request's branch and shows it in the Owner's browser. That code was written by an Agent, from text an attacker may have shaped, and the same browser is signed in to AI Office. Each sandbox is also on a network of its own that nothing outside can reach (ADR 0006). So **Previews are served only under a preview domain the Owner configures, a different site from AI Office's own, through a preview relay that is the only way in.** Without that domain, Previews are off. A local install uses `*.localhost`.

## Considered Options

- **A path under AI Office's address**: no set-up, but the page would share AI Office's origin and could act as the Owner.
- **Another port on the same host**: cookies are shared between ports.
- **A subdomain of AI Office's domain**: simplest DNS, but browsers treat it as the same site, so `SameSite` cookies are sent with its requests and it can set cookies for the parent domain.
- **A tunnel through an outside service**: no domain to configure, but private code would be served through a third party.
- **A separate domain, one host name per Preview** (chosen).

## Consequences

- The Owner needs a second domain with wildcard DNS and HTTPS certificates. AI Office refuses a preview domain that is the same site as its own address.
- The link from AI Office works once, for one Preview, and is exchanged for a cookie on that Preview's host name only. AI Office removes that cookie before passing the request on.
- AI Office's API refuses requests from a Preview's pages, and any a browser marks as another site's, so that a local install, where the sites are less separate, is covered too.
- The preview relay joins each Preview's network and forwards only to its configured port. The Preview reaches out only through that relay too, to the hosts the Owner allowed (ADR 0008), and holds no Gateway Key or GitHub token. It is not joined to the sandbox relay, which would offer it the AI Gateway.
- **The Owner's browser is not fenced.** A Preview's page can make the browser send what the page knows to any address. So Floor Secrets reach a Preview only when ticked for it, and must be test-only (ADR 0023).
