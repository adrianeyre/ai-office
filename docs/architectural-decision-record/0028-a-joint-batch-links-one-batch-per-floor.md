# A Joint Batch links one ordinary Batch per Floor

The Owner wants one Goal worked across several repositories, such as an API and the web app that uses it. Everything AI Office does belongs to one Floor: its Agents, Token Caps, Guidelines, Merge Policy, and what its Manager can read. So **a Joint Batch is one ordinary Batch on each Floor, linked by one combined Plan with dependencies between their issues. The Floor where the Goal is typed leads, and its Manager may read only the Floors the Owner's own words name.**

## Considered Options

- **One Batch that holds issues of several Floors**: one record, but every Stage, cap and rule reads its Floor from the Batch or issue, and each would need to learn that they can differ.
- **A new Floor for the combined work**: needs no new kind of Batch, but its Agents would push to repositories whose Owner-approved rules they do not follow.
- **Let the Manager choose the Floors**: less to type, but text planted in one repository could then have another read or changed.
- **One Batch per Floor, linked by a combined Plan** (chosen): the pipeline, the caps and the merge gate stay as they are. Only when an issue may start changes.

## Consequences

- The Floors are read from the Owner's typed Goal by plain code and fixed there. The leading Manager's tools take a Floor's name and refuse any other. A model can suggest a Floor only in words.
- The combined Plan always waits for the Owner, whatever a Floor's plan approval says, because it was written after reading several repositories. Issues are filed only once it is approved. That approval is why its pull requests follow each Floor's Merge Policy, unlike a chat request's (P2-3).
- Each other Floor's Manager checks its own part before the Owner sees the Plan. A Manager that cannot be asked holds the Plan back.
- An issue that depends on another Floor's starts once that pull request has merged and Merge Watch sees the branch green. A broken branch on one Floor therefore delays dependent work on another, and never its independent work.
- A Batch in a Joint Batch does not finish on a blocked issue, as others do: it waits for the Owner to replan the rest or stop.
- Replanning ends the Batches' unstarted part and makes new Batches for the new version, so a Floor can have several Batches in one Joint Batch.
- At most three Floors, and neither Recurring Goals nor one pull request, until this has been used.
