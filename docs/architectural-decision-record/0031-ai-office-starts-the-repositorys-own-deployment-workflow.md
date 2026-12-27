# AI Office starts the repository's own deployment workflow, and the Owner approves production

AI Office stopped at the merge, so the Owner deployed by hand. Going further means touching production. So **AI Office deploys only by starting a GitHub Actions workflow the repository already has. It holds no deployment credential. Staging may follow a merge by itself. Every production Deployment, a rollback included, starts only when the Owner approves it in AI Office.** ([PRD](../product-requirements-document/deployments.md), FR-435 to FR-448.)

## Considered Options

- **An Agent deploys from its sandbox**: flexible, but production credentials would sit beside a Model that reads untrusted text.
- **AI Office stores credentials and deploys in plain code**: no Model sees them, but AI Office becomes the way into every product, and needs code for every platform.
- **Only watch deployments something else starts**: safest, but leaves the Owner starting each one.
- **Production by itself too, on trusted Floors**: least work, but a mistake reaches customers before anybody has looked.
- **Roll back automatically**: quickest to recover, but older code on a changed database can do more harm.
- **Start the repository's workflow, and wait for the Owner at production** (chosen).

## Consequences

- The GitHub App needs **Actions: write** on these Floors, which can start any workflow in the repository. Only plain code uses it, for the workflow the Owner chose, and no sandbox token has it.
- Whether the right commit is deployed depends on the workflow honouring its input. The guide says so, and AI Office cannot prove it.
- A Deployment is not a Stage: it has no Agent, Role or label, so ADR 0003 stands.
- The parent PRD's non-goal of Agents operating live business systems stands too: AI Office starts a workflow, and no Agent does.
- Automatic production Deployments or rollbacks need a new ADR.
