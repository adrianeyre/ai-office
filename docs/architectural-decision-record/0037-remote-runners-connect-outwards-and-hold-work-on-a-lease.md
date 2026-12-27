# Remote Runners connect outwards and hold work on a lease

Sandboxes on other machines need work, files and the AI Gateway, and a machine can vanish while holding all three. Opening a port on each, or giving each a login to the other, would undo the limits of [ADR 0006](./0006-each-sandbox-has-a-network-of-its-own.md) and [ADR 0008](./0008-sandboxes-reach-only-the-gateway-and-allowed-hosts.md). So **a Runner opens one connection outwards to AI Office, with a key it got for a code that worked once. Everything goes through it, including its sandboxes' calls to the Gateway. It holds each piece of work on a numbered lease, which ends after 2 minutes of silence, and a result with an older number is refused.** ([PRD](../product-requirements-document/remote-runners.md), FR-574 to FR-587.)

## Considered Options

- **Docker's own remote API over SSH**: little to build, but AI Office would hold a login to each machine, as good as root there, and each would need a port open.
- **A queue service between them**: made for this, but one more thing to run and secure.
- **Work without leases, resumed when the machine returns**: loses nothing, but work might be done twice, or wait for ever.
- **An outbound connection with leases** (chosen).

## Consequences

- AI Office stays the only one that pushes to GitHub. A Runner returns commits, and never holds a token that can write.
- Work on a lost machine starts again from the last pushed commit, so what was not pushed is lost.
- Whoever controls a Runner's machine can read what its sandboxes are given. Runners are therefore only for machines the Owner has.
- **Macs:** macOS containers do not isolate as Linux ones do. Each sandbox on a Mac will get a virtual machine of its own, made from a clean image and thrown away afterwards, with the same relay as its only way out. Apple allows two at once on one Mac. Until that is built and passes the same network tests, enrolling a Mac is refused.
