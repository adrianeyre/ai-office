# A Risk Score is fixed rules, and never lifts a hold

The Owner wants more small changes to merge without them, and risky ones to wait. A Floor's Merge Policy knows only "automatically" and "send to me". So **each pull request gets a Risk Score worked out by fixed rules, and a Floor may merge automatically only up to the score its Owner chose. The score is a further condition on an automatic merge. It never lifts a check or hold that exists today, whatever it says.** ([PRD](../product-requirements-document/risk-score.md), FR-425 to FR-434.)

## Considered Options

- **Have a Model judge the risk**: it could understand what a change means, but it reads the pull request, whose text can argue for a lower score. Its answer also varies, and cannot be checked afterwards.
- **Have a Model only raise a score, never lower it**: safe, but the Owner could not predict what merges. It can be added later.
- **Let a Low score replace some holds**, such as a one-line change to `package.json`: this would save the Owner more, but those holds answer pen-test findings about what CI runs and what Agents read, where one line is enough to do harm.
- **Fixed rules, only ever adding a condition** (chosen).

## Consequences

- A missing or failed measurement makes a score Medium at best, so a Floor whose language Test Strength cannot measure merges little automatically under this policy.
- The rules cannot see meaning: a dangerous change in an ordinary file with strong tests can score Low. Review, QA and Owner-only Paths still stand in front of it.
- The thresholds are guesses until there is a record. The rules' version is kept with each score, so they can be judged against what later broke.
- Letting a score lift any hold needs a new ADR and a pen-test round.
