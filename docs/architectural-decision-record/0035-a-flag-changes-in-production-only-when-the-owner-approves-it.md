# A flag changes in production only when the Owner approves it

A flag lets a risky change reach a few people first. Changing one in production is as serious as deploying, and quicker to get wrong. So **AI Office uses the flag service the Owner already has, starting with Unleash. Only plain code holds its token. AI Office suggests widening a flag or turning it off, with the figures, and makes the change only when the signed-in Owner chooses it.** ([PRD](../product-requirements-document/staged-rollouts.md), FR-506 to FR-517.)

## Considered Options

- **AI Office is the flag service itself**: nothing to connect, but every product would then depend on AI Office being up, and ADR 0007's limits stop it being reached from outside.
- **Give Agents the flag service as an MCP Server**: possible already, but a Model that reads untrusted text could then change production.
- **Turn off by itself when errors rise**: quickest to recover, but errors rise for many reasons, and a stranger who can cause errors could turn a feature off.
- **Widen by itself when all is quiet**: least work, but quiet can mean that nobody used it.
- **Suggest, with the figures, and wait** (chosen).

## Consequences

- Unleash's Admin API token can change every flag in its project. It is sealed, used only for the flag of a Staged Rollout, and never reaches a sandbox, prompt or log.
- The only figures are errors, so a change that is slow or confusing but throws nothing is not noticed.
- With few errors AI Office cannot tell, and says so. The Owner of a quiet product decides without its help.
- Another flag service needs its own client, not a new ADR. Changing a flag without the Owner does need one.
