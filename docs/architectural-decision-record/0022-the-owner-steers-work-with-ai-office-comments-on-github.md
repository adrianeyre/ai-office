# The Owner steers work with `@ai-office` comments on GitHub

Until now AI Office read nothing anyone wrote on GitHub once an issue was in the pipeline: issue text is untrusted input (H10), so the coder's prompt carried only AI Office's own reviewers' comments, and triage's questions could be answered only by editing the issue. The Owner, who reads pull requests on GitHub, had no way to say "use the existing helper" to the coder without moving the issue by hand. So **a comment on a Floor's issue or pull request is an Owner Comment, and steers the work, when GitHub reports its author as the Floor's Owner login, it starts with `@ai-office`, and it was created after the issue entered the pipeline.** Its text as created is what counts; an edit never triggers anything and never changes what was asked. Review bodies and inline review comments count on the same terms.

## Considered Options

- **Keep ignoring GitHub comments**, and steer only from AI Office: safe, but the Owner reviews where the diff is, and would have to switch to AI Office to say one line.
- **Every comment the Owner writes counts**: no prefix to remember, but a note to a collaborator ("I'll look at this tomorrow") would become an order to the coder, and would start a round.
- **Read the comment as it stands when acted on**: simpler, but anyone with write access to the repository can edit another's comment, so the words acted on might not be the Owner's.
- **An `@ai-office` prefix, by the Owner login, as created** (chosen). A fixed word rather than the App's handle, because a Floor may be served by one of several Apps (ADR 0011).

## Consequences

- What an Owner Comment does depends on where its issue is: at triage it is the Owner's answer and triage runs again; at `needs-work`, `needs-review`, `needs-qa`, `needs-docs` or `needs-human` it sends the work back to the coder as a blocking comment from the Owner, needing no Proof (ADR 0021); at `ready-to-merge`, merged or closed it does nothing and the App says so.
- A round the Owner sends back counts toward no Round Cap and is ignored by stall detection: the Owner is the human of last resort, and capping their own instructions would hand the work back to them. Token Caps still apply.
- The App reacts 👀 to each Owner Comment it acts on, and each is an `owner.comment` event in the Activity Feed, so the Owner can tell an ignored comment from one being worked.
- Comments are read from webhook deliveries (`issue_comment`, `pull_request_review`, `pull_request_review_comment`) when webhooks are on, and by intake's poll otherwise, de-duplicated by comment id.
- The Owner login becomes a stronger credential than before: whoever controls that GitHub account can now direct Agents mid-task, as they could already open issues for them. Comments by anyone else, collaborators included, stay untrusted and unread.
