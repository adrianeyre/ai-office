# Exploratory QA chooses actions, and AI Office performs them

Exploratory QA has an Agent use a pull request's app freely. That app was written by an Agent and its pages may carry instructions, and the exploration must never reach production. So **the Agent's Model only chooses the next step from a fixed list. AI Office performs it in a browser that runs in the app's own container and refuses every address but the app's.** ([PRD](../product-requirements-document/exploratory-qa.md), FR-522 to FR-531.)

## Considered Options

- **Give the Agent a sandbox with a browser and a link to the Preview**: it could write any script, but its sandbox would have to reach a Preview's network, which ADR 0006 and ADR 0025 keep apart. A page could also talk it into running commands beside a Gateway Key.
- **Run the browser on AI Office's own host**: simplest to drive, but a hostile page would be opened next to the Docker socket and the App's key.
- **Use the Owner's Preview itself**: no second container, but the Agent's clicks would change what the Owner is looking at, and stopping one would stop the other.
- **A fixed list of actions, in a container like a Preview's** (chosen).

## Consequences

- The Agent has no shell, no Gateway Key in the container and nothing to run. The worst a page can do is waste its limits.
- Every finding is a list of plain steps, so AI Office can repeat it exactly, twice, without a Model.
- Only what plain code can see counts as broken, so a wrong total or a confusing message is not found.
- The container can still reach the hosts the Owner allows sandboxes to reach, as a Preview's can. An app that calls production from its own server needs that host left off the list, or its Floor Secret pointed at a test service.
- Drag and drop, file uploads and several windows are not in the list. Adding an action needs no new ADR while it is something a person does in the page.
