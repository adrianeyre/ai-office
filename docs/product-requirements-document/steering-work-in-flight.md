# PRD: Steering work in flight

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: all three releases, issues #86 to #95 (2026-12-15) |
| **Label** | `prd:steering` |
| **Date** | 2026-12-15 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Owner Comment, Send back, Floor Secret |
| **Decisions** | [ADR 0022](../architectural-decision-record/0022-the-owner-steers-work-with-ai-office-comments-on-github.md) (Owner Comments), [ADR 0023](../architectural-decision-record/0023-floor-secrets-reach-work-and-qa-sandboxes-and-never-leave-in-a-push.md) (Floor Secrets) |

## 1. Summary

The Owner can start work and approve its Plan, but once it is running they can only watch it or take it over. These additions let them steer it:

1. **Why each task exists.** Every Agent working an issue in a Batch is told the Goal behind it, the Batch's other issues and the Plan's notes for its issue.
2. **The Owner's work first.** Work from Recurring Goals and Hooks queues behind work the Owner asked for.
3. **What changed, and by whom.** `config.changed` records each setting's value before and after, and which of the Owner's passwords or API keys changed it.
4. **Owner Comments.** A comment the Owner starts with `@ai-office` on a Floor's issue or pull request answers triage's questions, or sends the work back to the coder.
5. **Send back from AI Office.** The Owner can request changes to a Plan, and send a `needs-human` pull request back to the coder with a note.
6. **Floor Secrets.** Named values the Owner gives a Floor's work and QA sandboxes, so tests that need a test credential can run.

They ship in three releases: 1 to 3, then 4 and 5, then 6.

## 2. Problem

- **Agents work an issue without knowing why.** A coder's prompt carries the issue, its Spec and the Handoffs, but not the Goal the Owner typed, the Batch it belongs to, or the note the Owner wrote on its line of the Plan. A reviewer may block a change the Goal asked for as out of scope.
- **Scheduled work holds up the Owner's.** A Recurring Goal's Batch, approved on Monday morning, takes the sandboxes ahead of the fix the Owner asked for an hour later, if it is older and its Floor ranks higher.
- **Configuration history says what changed but not to what.** `config.changed` lists the keys changed, never their values, and not which of the Owner's passwords or API keys made the change.
- **GitHub comments are ignored.** The Owner reviews pull requests on GitHub, but a comment there, even "use the existing `formatPrice` helper", never reaches the coder. Triage's questions are posted as a comment, yet a reply is not read: the Owner must edit the issue.
- **Steering from AI Office is all or nothing.** A Plan can be edited or approved, not sent back with "split #4, it's two changes". A `needs-human` pull request can only be taken over on GitHub; it cannot be returned to the coder with what to do.
- **Tests that need a secret never run.** A sandbox's environment is a fixed allowlist, so a repository whose tests need a test database or a payment provider's test key cannot run them, and QA works without them.

## 3. Goals

1. Every Agent working an issue in a Batch knows the Goal and the Plan's notes behind it.
2. Work the Owner asked for never waits behind work a schedule or event asked for.
3. The Owner can see what each setting was before and after a change, and who changed it.
4. The Owner can answer triage and steer a pull request from GitHub, in one comment.
5. The Owner can return a Plan or a pull request with a note, from AI Office, without taking the work over.
6. A Floor's tests that need test credentials can run in its sandboxes, without those credentials leaving in a push.

## 4. Non-goals

- **Every comment as an instruction.** Only Owner Comments, starting with `@ai-office` (ADR 0022); comments by anyone else, collaborators included, stay unread.
- **Acting on comment edits.** An Owner Comment counts as created.
- **Pre-empting running work.** Queue order decides what starts next; nothing stops a running task for a more important one.
- **Production credentials in sandboxes.** Floor Secrets are for test-only credentials; the Floor's Models will see them.
- **Secrets for reviewers, docs or designer Agents.**
- **Values of credentials in `config.changed`.**

## 5. Key scenarios

1. **The why.** The Owner asks the Manager "make checkout work for guests". The Plan gives #41 (guest session) and #42 (guest checkout form); the Owner annotates #42 "reuse the address form". The coder on #42 is told the Goal, that #41 is in the same Batch, and the annotation, and the reviewer does not block the guest session change as out of scope.
2. **Monday morning.** A Recurring Goal's Batch of four test issues was approved at 09:05. At 09:30 the Owner labels a bug `ai-office` on another Floor. With three sandboxes busy, the bug takes the next free one, ahead of the Batch's remaining issues.
3. **Who changed the cap?** The Floor's daily Token Cap went up overnight. The Activity Feed reads "Floor web-shop: daily Token Cap 2,000,000 → 5,000,000, by API key ci-tools".
4. **A comment on the pull request.** Reviewing PR #14 on GitHub, the Owner writes "@ai-office use the existing formatPrice helper rather than a new one". The App reacts 👀; the coder's next round gets it as a blocking comment from the Owner; the round counts toward no cap.
5. **Answering triage.** Triage asks "which currency should the totals use?" on #50. The Owner replies "@ai-office GBP throughout". Triage runs again with the answer and picks the issue up.
6. **Not quite.** The Owner opens the whiteboard, chooses **Request changes** and writes "split #4, it's two changes". The Manager replans; the next version shows the request and splits #4. The Owner approves it.
7. **Back to the coder.** A pull request reaches `needs-human` after a QA conflict. From the Notice the Owner chooses **Send back to the coder** with "QA is right, the empty-basket case must show the message". The note is posted on the pull request as the Owner's, and the coder takes it up at `needs-work`.
8. **Tests that need a database.** The Owner adds `TEST_DATABASE_URL` as a Floor Secret for the work and QA Stages, and the database's host to the Floor's allowed hosts. The coder's integration tests now run. A coder that wrote the value into a fixture has its push refused, and the Owner gets a Notice naming the secret, not its value.

## 6. Functional requirements

### 6.1 Why each task exists (first release)

- **FR-173 (what is given):** when an issue is worked as part of a Batch, each Agent's prompt for it, at every Stage, has a "Why this work exists" section with:
  - the Goal's words: the chat request, `/goal` or Recurring Goal text, quoted as the Owner's own; for a Batch from "complete issues …" or a Spec, the command or the Spec's title;
  - the Batch's other issues, by number and title;
  - the Manager's Plan note and the Owner's annotation for this issue, when there are any.
- **FR-174 (no Batch, no section):** an issue picked up by its label alone, outside any Batch, has no such section. The section is redacted as Plan notes are, and counts toward the prompt's size as any other section.

### 6.2 The Owner's work first (first release)

- **FR-175 (scheduled work):** work in a Batch a Recurring Goal's run proposed, and Hook runs, are **scheduled work**, even once the Owner has approved the Plan. All other work is the Owner's.
- **FR-176 (queue order):** the work queue gives the next free sandbox or Agent to the Owner's work before scheduled work; within each, the order is unchanged (Floor priority, then triage priority, then oldest first). Running work is never stopped for queued work.
- **FR-177 (visible):** the wall board and the work queue mark scheduled work as such, and say when it is waiting behind the Owner's.

### 6.3 What changed, and by whom (first release)

- **FR-178 (values):** each `config.changed` event records, for each key changed, its value before and after. Credentials (AI Account tokens, Gateway Keys, Floor Secrets, Connection secrets and the like) keep today's "changed, value hidden". A text value longer than 500 characters, such as Role instructions or a Skill's body, is recorded as "changed (1,204 → 1,388 characters)", without either value.
- **FR-179 (who):** each `config.changed` event carries `by`: the label of the Owner password or the name of the API key whose session made the change, `manager`, or `system`. Other events that carry `by` today keep their values.
- **FR-180 (shown):** the Activity Feed shows each change as "setting: before → after, by …", and filters by `by`.

### 6.4 Owner Comments (second release)

- **FR-181 (what counts):** a comment on a Floor's issue or pull request is an Owner Comment when GitHub reports its author as the Floor's Owner login (as intake checks it), its text starts with `@ai-office` (any case, after leading whitespace), and it was created after the issue entered the pipeline. A pull request review's body and its inline comments count on the same terms. Only the text as created counts; an edit never triggers anything (ADR 0022).
- **FR-182 (seen):** with webhooks on, `issue_comment`, `pull_request_review` and `pull_request_review_comment` deliveries are acted on when they arrive. Intake's poll also lists comments and reviews created since its last run on every issue and pull request in the pipeline, so Owner Comments are seen with webhooks off. Each is acted on once, by comment id.
- **FR-183 (at triage):** an Owner Comment on an issue waiting on triage's questions is the Owner's answer: triage runs again with the comment added to the issue as the Owner's text, as an edit to the issue would. Editing the issue keeps working.
- **FR-184 (in flight):** an Owner Comment on an issue at `needs-work`, `needs-review`, `needs-qa`, `needs-docs` or `needs-human` sends it back: the issue goes to `needs-work`, and the coder's next round gets the comment as a blocking comment from the Owner, ahead of reviewers' comments. It needs no Proof (FR-153). An inline review comment keeps its file and line. Work running on the issue finishes its current step first.
- **FR-185 (outside the caps):** a round the Owner sent back counts toward no Round Cap, neither the QA cap nor the overall cap, and stall detection ignores it. Token Caps apply as to any round.
- **FR-186 (nothing to steer):** an Owner Comment on an issue at `ready-to-merge`, merged or closed does nothing, and the App replies "Nothing to send back: #14 is ready to merge". An Owner Comment on an issue not in the pipeline is ignored.
- **FR-187 (acknowledged):** the App reacts 👀 to each Owner Comment it acts on. Each is an `owner.comment` event in the Activity Feed with the issue, what it did, and the comment's first 500 characters, redacted.

### 6.5 Send back from AI Office (second release)

- **FR-188 (Request changes on a Plan):** the whiteboard offers **Request changes** on a Plan awaiting approval, with a note of up to 2,000 characters. The Manager replans against the note as the Plan's next version, which shows the note it answers. Approval remains the only thing that starts a Batch. Each request is a `plan.changes_requested` event.
- **FR-189 (Send back to the coder):** the action Notice for a `needs-human` pull request, and its issue's card on the wall board, offer **Send back to the coder**, with a note of up to 2,000 characters. It does what an Owner Comment does at `needs-human` (FR-184, FR-185). The App posts the note on the pull request, headed "From the Owner, via AI Office:", so GitHub keeps the record; that comment is not read again as an Owner Comment.

### 6.6 Floor Secrets (third release)

- **FR-190 (what they are):** a Floor's **Secrets** card in Floor settings holds named values (names as environment variables, `[A-Z_][A-Z0-9_]*`, not one AI Office's sandbox environment already sets). Only the Owner adds, changes or deletes them, there and in their API (ADR 0023). Values are encrypted at rest and never shown again after saving; they are left out of configuration export and Floor Template export, and an import never sets them.
- **FR-191 (which sandboxes):** each Floor Secret is ticked for the work Stage, the QA Stage, or both. AI Office sets it in the environment of the sandboxes of that Floor's Agents at those Stages, Contractors included. Reviewers, docs and designer Agents never get them. A Floor Secret does not add its host to the Floor's allowed hosts; the card says so.
- **FR-192 (told):** the card warns "Use test-only credentials: this Floor's Models will see these values."
- **FR-193 (never pushed):** before pushing a branch, AI Office checks the diff for each of the Floor's Secret values (values shorter than 8 characters excepted). A match refuses the push, holds the issue at `needs-human`, and raises an action Notice naming the secret and the file, never the value.
- **FR-194 (redacted):** Floor Secret values are redacted, as credentials are, from the Activity Feed, logs, Notices, Connections, terminal recordings and stored Gateway request and response bodies. The live request to the Model is not changed.
- **FR-195 (visible):** adding, changing, re-ticking or deleting a Floor Secret is a `config.changed` event with its name and Stages, never its value; a refused push is a `push.refused_secret` event.

## 7. Verification

- **Unit tests:**
  - the "Why this work exists" section for each kind of Batch, and its absence outside one;
  - queue order with the Owner's and scheduled work mixed, across Floors;
  - `config.changed` values: credentials hidden, long text counted, `by` from a password session, an API key session, the Manager and the system;
  - Owner Comment matching: author, case and whitespace of the prefix, created before the pipeline, edits, review bodies and inline comments, de-duplication between webhook and poll;
  - what an Owner Comment does at each label, and that its rounds count toward no cap;
  - the push guard's diff scan, including short values and values split across lines;
  - redaction of Floor Secret values.
- **Orchestrator scenarios with fake GitHub and a fake sandbox:** scenarios 1 to 8 in §5, and a comment by a collaborator that starts with `@ai-office` being ignored.
- **Pen-test cases:** a collaborator editing an Owner Comment after it was created; a forged webhook delivery; a Floor Secret written to a commit, a log line and a Gateway request.
- **Route and component tests:** **Request changes** on the whiteboard, **Send back to the coder** on the Notice and the wall board, the Secrets card, and the Activity Feed's before → after rows. Configuration export and import leave Floor Secrets out.

## 8. Rollout

Each release is its own pull request with its guide sections: the why and queue order in [the issue pipeline](../guide/issue-pipeline.md), `config.changed` in [Events and chat](../guide/events-and-chat.md), Owner Comments and Send back in [the issue pipeline](../guide/issue-pipeline.md) and [Batches, Plans and memory](../guide/batches-and-memory.md), and Floor Secrets in [Floors and Agents](../guide/floors-and-agents.md). Schema changes ship with migrations (ADR 0020). A Floor with no Floor Secrets, whose Owner writes no Owner Comments, behaves as before, apart from the "Why this work exists" section and queue order.
