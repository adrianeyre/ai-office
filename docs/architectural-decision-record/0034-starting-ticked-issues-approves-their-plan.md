# Starting ticked issues approves their Plan, and their merges follow the Floor's policy

Today the Owner chooses between two ways to have existing issues worked. "complete issues …" follows the Floor's Merge Policy, but keeps its plan approval on the whiteboard. A chat request or `/goal` starts at once, but its pull requests always wait for the Owner (ADR 0009, ADR 0012). The Manager Screen lets the Owner tick issues, read a summary and press **Start**. So **Start stands as the Plan's approval, and a Batch of only ticked issues follows the Floor's Merge Policy, with every hold that policy has. A Batch holding any issue the Manager wrote still goes to the Owner to merge.** ([PRD](../product-requirements-document/manager-screen.md), FR-487 to FR-489.)

## Considered Options

- **Treat Start as `/goal`**: nothing new to reason about, but every pull request waits for the Owner, even on a Floor set to merge automatically. That works against having more merged safely without them.
- **Treat Start as "complete issues"**: follows the policy, but asks the Owner to approve on the whiteboard what they have just approved in the summary.
- **Let everything started here follow the policy**: simplest to explain, but a Plan and issues written by a Model that has read untrusted content could then merge unseen, which pen-test finding P2-3 closed.
- **Go by who chose the issues** (chosen). ADR 0009's fence is there because a Model wrote the work. Here the Owner picked each issue, and no Model may add one.

## Consequences

- Plain code makes the Batch from the ticked numbers. A Model orders it and assigns Agents, and never adds an issue. A Plan that goes beyond the summary waits on the whiteboard.
- Ticked issues pass the same checks as a typed command's, so somebody else's issue still needs the Owner's `ai-office` label.
- An issue a Model wrote earlier and the Owner approved for filing counts as ticked once the Owner ticks it, as it does for "complete issues" today.
- The Owner approves the summary, not the Plan's order and assignments. Those are on the whiteboard to change while the Batch runs.
- `batch.approved` records the summary that stood as approval. The typed commands and `/goal` are unchanged, so ADR 0012 stands for them.
