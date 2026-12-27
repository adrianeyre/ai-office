# The Owner adopts other people's issues in their own words

Agents work only text the Owner wrote or approved, as anyone who can open an issue could otherwise instruct them (H10). That left the Owner retyping every collaborator's report. The request inbox shows those issues, but the rule does not move: **an issue somebody else opened reaches an Agent only as a new issue holding the words the Owner typed. The original is never given to a Model, in whole, in part or in summary.** The boxes start empty, and no Model suggests the wording.

## Considered Options

- **Adopt the original by labelling it**: works today, and stays (PRD FR-8): the Owner's `ai-office` label approves the text as it was then. But it gives Agents a stranger's words, which the Owner may have only skimmed.
- **Have a Model rewrite it for the Owner to approve**: less typing, but a Model reads hostile text, and its rewrite carries the attacker's intent under the Owner's name.
- **Edit the original to the Owner's wording**: one issue rather than two, but it changes what somebody else wrote, and they can edit it again.
- **A new issue in the Owner's words** (chosen).

## Consequences

- AI Office files the adopted issue as its App, so GitHub does not show the Owner as its author. Intake takes it because AI Office recorded that the Owner adopted it, never because of who opened it or its labels.
- Later edits by anyone else are not worked, as with any issue whose text the Owner approved.
- The link to the original is in a comment, not in the issue's text, so it is in no prompt. A sandbox's GitHub token can still read the repository's issues (FR-19), so an Agent that went looking could open the original. Its prompt never points there, and what it reads is untrusted like any other content.
- The Manager's list of open issues leaves out other people's, until the Owner labels them.
