# AI Office prepares a revert, and the Owner merges it

Merge Watch finds that a merge has broken a Floor's default branch. The quickest way back to green is to revert that merge, and AI Office already merges pull requests by itself on Floors set to merge automatically. But the cause is worked out from which check failed and what merged since, which is a good guess and not proof. So **AI Office opens a revert pull request when there is a single Suspect that it opened itself, and never merges one: only the Owner does, on any Floor, whatever its Merge Policy.**

## Considered Options

- **Only tell the Owner**: safest, but the Owner then does by hand what plain code can prepare.
- **Revert automatically on Floors that merge automatically**: quickest, but a flaky test or a CI outage would remove good work, and a revert can itself break what was built on top of it.
- **Prepare the revert, and wait for the Owner** (chosen).

## Consequences

- The default branch stays broken until the Owner acts. Automatic merges on that Floor are paused meanwhile, so nothing piles up on it.
- With several Suspects, or one AI Office did not open, no revert is prepared.
- No label or per-issue setting makes a revert merge automatically.
- The Scorecard blames an Agent only after the Owner merges the revert or asks for a fix. That record will show how often the single Suspect was right, which any later proposal to revert automatically should be judged on, in a new ADR.
