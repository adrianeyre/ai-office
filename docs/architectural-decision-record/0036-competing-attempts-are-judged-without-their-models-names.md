# Competing Attempts are judged without their Models' names

When several Models try one issue, something has to pick one. Tests are the fairest judge but often cannot separate attempts that all pass. A reviewer can, but a Model may favour its own family's work, or a name it expects more of. So **tests rule out first, and then one reviewer picks from what is left, given the diffs as A, B and C in random order, with nothing saying which Model, Agent, cost or time is behind each. Only the winner is pushed.** ([PRD](../product-requirements-document/competing-attempts.md), FR-537 to FR-548.)

## Considered Options

- **The Owner picks**: most trusted, but holds every hard issue up on the Owner.
- **The first to pass**: cheapest, but rewards speed over quality.
- **A pull request for each**: visible on GitHub, but floods it, and each would start CI and review.
- **Tests, then a blind reviewer** (chosen).

## Consequences

- A Model may still recognise its own style. Nothing here prevents that.
- The attempts not chosen exist only in AI Office, and are deleted after 90 days.
- The winner still goes through review, QA and docs: being chosen approves nothing.
- With no test command, the reviewer alone decides, and the results say so.
