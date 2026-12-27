# Batches, Plans and memory

Batches and Plans on the whiteboard, and repository, office-wide and Role memory. Part of the [AI Office guide](README.md); back to the [README](../../README.md).

## Batches and Plans

"complete issues 1 to 5" in the [Manager chat](events-and-chat.md#the-manager-chat) hands
the Floor's Manager a **Batch** (PRD FR-25, §5 scenario 1;
`createBatches` in `@ai-office/orchestrator`). The Manager reads the
issues and drafts the Batch's **Plan**, which is kept, versioned, and
shown in the chat's answer.

- **Which issues.** Each issue named is read with the Manager's own
  GitHub client. Only the Owner's issues go in (opened by the Owner, or
  labelled `ai-office` by them, as for intake), and those the GitHub App
  filed as the Owner approved them in a Grilling Session (FR-81; see
  [Grilling Sessions](events-and-chat.md#grilling-sessions)), which
  intake leaves alone. An issue that is closed,
  not found, already in the pipeline or waiting in another open Batch is
  left out, and the Plan says why. With none left, no Batch is made.
- **The Manager's Model drafts the Plan**, through the AI Gateway with
  the Manager's own Gateway Key (so it counts against its Token Caps). Its
  prompt names the Floor's coders and the work each has, and quotes each
  issue as untrusted text, redacted first. Its answer must be one JSON
  object (`planDraftSchema` in `@ai-office/shared`): a `summary`, and every
  issue once, in the order to work them, each with the issues it
  `dependsOn` (only ones before it), the `files` it is likely to change, the
  coder (`agent`) to work it or null, and a `note`. On a Floor with
  several work Roles it may also give an issue its `roles`, in turn
  ([below](#several-work-roles-on-one-issue)). An answer that is not
  one, or does not fit the Batch, is sent back once, saying what is wrong.
- **Plain code completes it** (`planFromDraft`):
  - two issues likely to change the same file are an **overlap**, and run
    one after another: the later depends on the earlier;
  - an issue given to no coder goes to the one with the least work, queued,
    running or given out by the Plan, as dispatch chooses
    ([above](issue-pipeline.md#the-work-queue));
  - issues with no dependency between them form **parallel groups**: each
    group runs once every issue it depends on is done.
- **AI Office's rules plan** when the Manager is paused or has no Model,
  the Gateway refuses the call, or the Model answers twice with no Plan:
  the issues in the order named, all at once, shared out across the
  coders (`planByRules`). The Plan says so, and why.
- **Kept and versioned.** A Batch is a row in `batches` (the issues in the
  order named, its status and its Manager); each version of its Plan is a
  row in `plans` (version 1 is the Manager's draft): who drafted it, its
  summary, its issues in order with their titles, dependencies, likely
  files, coders and notes, its overlaps, its parallel groups and the
  issues left out. `batch.planned` records each version in the Activity
  Feed.
- **Plan approval on** (a new Floor's default): the Batch awaits approval,
  and nothing starts until the Owner approves its Plan on the Floor's
  [whiteboard](#the-whiteboard-approving-editing-and-replanning-a-plan),
  editing it there first if they like. Then its work starts as below.
- **Plan approval off:** work starts at once. Each issue whose
  dependencies are done (closed, as a merged pull request closes them)
  goes through the Manager's [triage](issue-pipeline.md#triage) into the pipeline at
  `needs-work`, queued for the coder its Plan gives it to. The rest wait in
  the Batch, which checks every minute and starts each as its
  dependencies close, so its branch starts from their merged work. The
  start is a `batch.started` event and an info Notice, "Batch started on
  web-shop: 5 issues, work started on #1, #3 and #5", linking the chat and
  the issues. Which issues have started is kept in `batch_issues`, so none
  starts twice, across restarts too.
- **Overlapping issues run one after another** (FR-25.5): the later
  starts only once the earlier is closed by its merged pull request, from
  a default branch that has its work, and before review every branch is
  [rebased onto the work merged meanwhile](issue-pipeline.md#from-issue-to-pull-request).
- **API.** `GET /api/floors/:floorId/batches` lists a Floor's Batches,
  newest first, each with its latest Plan and the issues started; `GET
  /api/floors/:floorId/batches/:batchId` gives one with every version of
  its Plan (`404 batch_not_found` otherwise).

### Batches from the Manager chat

A request the Owner makes in the Manager chat, such as "add a status to
orders and show it on the orders page", is a Batch too (PRD FR-24, FR-25;
[ADR 0004](../architectural-decision-record/0004-the-manager-files-issues-for-its-chats-requests.md)).
The Manager files its issues and hands them over with the Plan it settled
in the chat ([how](events-and-chat.md#requests-batches-and-contractors)).
A request, or `/goal`, may also name the Floor's existing issues, such as
"please get issues 1 to 10 done in one PR"
([ADR 0012](../architectural-decision-record/0012-a-chat-request-or-goal-can-work-existing-issues.md);
[how](events-and-chat.md#goals-plain-requests-and-goal)): they go in the
same Batch, before the new ones, at most 10 issues in all.

- **Its issues are the Owner's.** The GitHub App opened them, so intake
  leaves them alone, but the Batch takes them as the Owner's, as it does a
  Grilling Session's: they enter work only through their Batch. Only the
  issues the Manager filed are taken so (`filed` on `ChatBatchRequest`):
  an existing issue is checked as a command's are, so one someone else
  opened is left out unless the Owner labelled it `ai-office`, and an
  issue left out leaves the settled Plan.
- **Its Plan** is the chat's, by issue number: order, dependencies, likely
  files, work Roles and, for an issue in a one-off Role, its Contractor.
  Plain code checks and completes it as any draft (`planFromDraft`); if it
  does not hold, the Manager drafts one as usual. Only a chat request's
  Batch plans with the Contractors in one-off Roles: a Batch handed over
  by "complete issues …" never gives them work.
- **It starts at once**, whatever the Floor's plan approval: the request
  stands as the Plan's approval, once a check that read only the Owner's
  own words and the Plan has found the Plan does what the Owner asked and
  nothing else (P2-3,
  [how](events-and-chat.md#requests-batches-and-contractors)); without
  that, nothing is filed; nor when it names a file only the Owner may ask
  for and the Owner did not (ADR 0009). Its pull requests always go to
  the Owner to merge, whatever the Floor's Merge Policy, unless the Owner
  adds `ai-office:auto-merge` to an issue themselves. The approval is
  recorded as the Owner's: `batch.approved` names the chat message, and
  the whiteboard and the Activity Feed say "approved by your request in
  Manager chat". The Plan is still on the whiteboard, and
  the Kickoff and Wrap-up are held as for any Batch; its Contractors
  acknowledge the Plan with the rest.
- **Several at once.** Each request is its own Batch (`chat_message_id` on
  `batches` names the Owner's message), running alongside the Floor's
  other Batches, with its own Plan and Wrap-up. "pause", "skip 4" and
  "move 5 up" work on it as on any other, and "stop" calls off the newest
  under way ([how](events-and-chat.md#goals-plain-requests-and-goal)).
- **One pull request** when the Owner's words ask for it ("in one PR"),
  as "complete issues … in one PR" does
  ([below](#one-pull-request-for-a-batch)); otherwise one per issue.
- **When it finishes**, the Manager posts its Wrap-up's summary in the
  chat, and its Contractors leave once idle
  ([Contractors](floors-and-agents.md#contractors)).

### Several work Roles on one issue

On a Floor with more than one work Role, such as an Online store's
merchandiser and copywriter, a Plan may give an issue an **ordered list
of work Roles**, which take turns on its one branch before review (PRD
FR-25 (1), §5 scenario 11;
[ADR 0003](../architectural-decision-record/0003-roles-are-data-on-four-fixed-stages.md);
`work/turns.ts` in `@ai-office/orchestrator`). "Add the autumn range" can
go to the merchandiser for the product data, then to the copywriter for
its words.

- **The Manager drafts them.** Its Plan prompt lists the Floor's work
  Roles with their routing descriptions and the coders in each, and asks
  for each issue's `roles` by name, in the order they take turns: one by
  default, several only when the issue needs each one's own work. Plain
  code checks them: each one of the Floor's work Roles, once (at most
  five), and the issue's coder one of its first Role's (a coder is
  chosen there by load when the Plan names none). An issue given no Roles
  gets its one Role from the Manager's [triage](issue-pipeline.md#routing-between-work-roles)
  as it starts, as before. AI Office's rules give none. A Floor with one
  work Role never has them: its prompt says nothing of Roles.
- **Kept in the Plan.** Each issue of a Plan keeps its Roles' ids,
  `roles` in `plans.items`; the chat's answer says "Mia (merchandiser,
  then copywriter)" and the whiteboard "Work Roles, in turn: merchandiser,
  then copywriter".
- **Starting the issue.** Its Roles settle its triage's routing, ahead of
  any `role:` label, without asking the Manager's Model to choose or the
  Owner with a Notice (a choice the Owner was asked for meanwhile is
  settled, and its Notice closed). The triage's comment says "### Role:
  merchandiser, then copywriter", and `issue.routed` records the first,
  "(by its Batch's Plan)". The turns are kept in `issue_work_turns`: the
  Roles, whose turn it is, and the files each Role's commits changed.
- **Taking turns.** The work queue gives the issue's `needs-work` work to
  an Agent in the Role whose turn it is. When that Role is not the last,
  its Agent's commits are pushed to the branch (each with that Agent's
  own `Agent:` trailer), its Handoff is kept, the issue is let go at
  `needs-work`, and its work is queued again, for the next Role. That
  Agent's prompt names every Role in order, says whose turn it is, and
  quotes the Handoff before it as untrusted; the Handoff is a `handoff`
  event as it starts, which is the ticket's walk between their desks. The
  issue's progress comment says it was "Handed on". Only after the last
  Role is the branch rebased, the pull request opened and review queued.
- **Review Loop fixes** go back to the work Role whose changes the
  blocking comments concern: the one Role whose commits changed every
  file they are on. When that is unclear (they are on files several
  Roles changed, or none did), the fix goes to the last Role. A fix goes
  straight back to review; anything else that sends the issue back, such
  as QA, goes to the last Role.

Parallel work Roles on one issue are out of scope: the Roles always take
turns.

### One pull request for a Batch

"complete issues 1 to 10 in one PR" (or "in one pull request", "as one
PR", "in a single PR") hands the Manager a Batch whose issues all go in
**one pull request** (PRD FR-25a;
[ADR 0010](../architectural-decision-record/0010-a-batch-may-ship-as-one-pull-request.md);
`batches/one-pull-request.ts` in `@ai-office/orchestrator`). So does a
chat request or `/goal` whose own words ask for one
([ADR 0012](../architectural-decision-record/0012-a-chat-request-or-goal-can-work-existing-issues.md)).
Without it, each issue has its own pull request, as before.

- **Kept on the Batch.** `one_pull_request` on `batches` (false by
  default) says so; the API's Batch has `onePullRequest`, the whiteboard
  shows "One pull request" with the branch's name, and the Plan in the
  chat says so.
- **One at a time, in the Plan's order.** The Plan's parallel groups are
  one issue each. An issue starts once every issue before it in the Plan
  is `ready-to-merge` (or closed), rather than once its dependencies are
  closed: nothing of the Batch merges until all of it does. The chat's
  answer says "#3 starts once #1 and #2 are ready to merge."
- **One branch.** Every issue is worked on `ai-office/batch-<id>`, each
  building on the commits of the issue before it. As an issue starts, the
  branch's head is kept as its base (`base_sha` on `batch_issues`; none
  for the first): the issue's own work is what comes after it. The
  branch is not rebased before review, so the commits earlier issues'
  reviewers approved stay as they were.
- **Every Stage, for every issue.** Each issue still has its own labels,
  Review Loop, QA, docs and design review. Each Stage's prompt says the
  branch is the Batch's and where this issue's work begins; the
  reviewers are shown only the issue's own diff (from its base), and the
  docs Agent and designer read `git diff <base>...HEAD`. Review comments
  go on the pull request's own diff.
- **One pull request**, opened as the first issue goes to review and
  written again (title and body) each time an issue goes to review and
  when the Merge Policy considers it. Its title is "Batch 7: #1, #2 and
  #3" (or "Batch 7: 10 issues, #1 to #10"). Its body follows the `pr`
  Skill's shape: a **Summary** with a tree of the Batch's issues and where
  each is, a sketch of the files it changes (`+` added, `-` removed) and
  `Closes #N` for each issue that has joined it; **Evidence**, before and
  after, for each issue (its review round and verdict, QA's result and its
  stage); and the **Merge Danger**: a two-way door (one-way when it
  changes database migrations) and its blast radius (small, moderate or
  wide, by the files it changes), saying when it goes to the Owner
  whatever the Merge Policy. Each issue's joining is a
  `pull_request.opened` event, so the Wrap-up links the pull request for
  each, once.
- **Merged together.** The Merge Policy waits until every issue still
  open is `ready-to-merge`: until then each issue that gets there simply
  waits. An issue at `needs-human` holds the whole pull request, and an
  action Notice says "Batch 7's pull request is held: #4 is handed to
  you, and its issues merge together." Once all are ready, the gate asks
  of each issue what it asks of one: its required reviewers approved its
  own work as it stood when the next issue began (or the head), no
  blocking comments remain, and no cap was exceeded. An issue whose
  reviewers approved before commits were pushed on it goes back to them,
  as for one pull request. Any issue's `ai-office:manual`, or a chat
  request's issue, sends it to the Owner; "Approve and merge" merges only
  while every issue is still ready. The merge is a `pull_request.merged`
  event for each issue, and GitHub closes them all.
- **"skip" and "move"** change only the issues still to start, as for any
  Batch; an issue that has started stays in the pull request, and
  skipping it is refused. A skipped issue never joins the pull request.

A one-pull-request Batch's branch is one lane on the
[Branches page](events-and-chat.md#the-branches-page), drawn heavier than an
issue's, naming the issue at work on it now and where each of its issues
stands.

### Changing a Batch mid-way: "skip" and "move"

In the [Manager chat](events-and-chat.md#the-manager-chat), "skip 4" (or "skip 4 and 6")
and "move 5 up" (or "down") change the Floor's open Batch whose latest
Plan holds the issues (PRD FR-24, FR-25.4; `change` in `createBatches`).
The answer names the new version and lists the Plan, marking the issues
started.

- **Before approval** they are edits like the whiteboard's
  ([below](#the-whiteboard-approving-editing-and-replanning-a-plan)): the
  Manager replans, and a skipped issue is left out ("you skipped it").
  Work still starts only once the Plan is approved.
- **Once work is under way**, AI Office's rules replan the Batch as the
  next version (`replanMidBatch`), **without restarting finished work**:
  - the issues whose work has started come first, exactly as they were
    (coder, likely files, note, dependencies), and their work carries on
    untouched: nothing is queued, triaged or started again;
  - only the issues still to start are skipped or reordered: "move 5 up"
    swaps #5 with the issue still to start before it;
  - they keep their likely files, coders (while still the Floor's enabled
    coders) and notes, and the dependencies still before them; overlaps
    are sequenced again in the new order, so an issue moved above one it
    shares a file with now runs first, and the other waits for it. An
    issue that has started is never given something new to wait for;
  - a skipped issue is left out ("you skipped it while the Batch was
    under way"), so the Batch no longer holds it and it never starts;
  - whatever the new version lets start starts at once, through triage.

  It is a `batch.planned` event with `editedFrom`. The Manager's Model is
  not asked: the Owner's command says what changes, and the rest is the
  Plan's own rules.
- **Refused, changing nothing:** skipping or moving an issue whose work
  has started ("#3's work has started, so it is not skipped: work that
  has started carries on"), moving the first issue still to start up (or
  the last down), skipping every issue of a Plan, an issue in none of the
  Floor's open Batches, or issues in different Batches at once.
- A change, an edit, an approval and the minute's check never overlap on
  one Batch, so nothing starts twice.

### The whiteboard: approving, editing and replanning a Plan

Each Floor's **whiteboard** (PRD FR-25 (3), FR-58; §5 scenario 1) shows
its Batches' Plans, current and past, at `/floors/<floor>/whiteboard`
(linked from Floor Settings), and in the meeting room of the 3D Office
(`/?floor=<floor>&inspect=whiteboard:<floor>`), which opens the same
panel (`Whiteboard` in `apps/web/src/whiteboard.tsx`).

- **What it shows.** It opens on the Batch awaiting approval (or the
  newest; `?batch=<id>` names one), and lists every Batch of the Floor to
  pick from. A Batch's Plan is shown issue by issue, in order: its title
  (linking the issue on GitHub), its work Roles in turn (if the Plan
  gives it any), its coder (linking the Agent), what it runs after, its
  likely files, the Manager's note and the Owner's, then
  the parallel groups, the overlaps and what was left out, and which
  issues have started. **Version** goes back through every earlier
  version, each saying how it came to be ("drafted", "replanned after
  your edits to version 1" or "replanned after you asked for changes to
  version 1", and whether by AI Office's rules). It changes live, on
  `batch.*` and `plan.*` events.
- **An issue given to an Agent that does not take its Size** (Scorecards
  PRD, FR-134) is flagged on it, "Ada takes only small issues", with the
  issue's Size from its triage (`sizes` in the Batch's detail). The Plan
  stands as the Owner approves it: the flag is there to be seen before
  approval, and dispatch follows the Plan (see
  [dispatch by Size](issue-pipeline.md#the-work-queue)).
- **A Grilling Session.** While one runs, the whiteboard shows it above
  the Plans: its live outline, the decisions settled so far and where its
  documents are kept (PRD FR-80; see
  [Grilling Sessions](events-and-chat.md#grilling-sessions)).
- **"Plan awaiting approval".** A Batch made with plan approval on raises
  an action Notice, "Plan awaiting approval on web-shop: Batch 3, 5
  issues", linking its issues; its **Open Plan** opens the whiteboard on
  that Batch (FR-49). It closes, as acted on, once the Plan is approved.
- **Editing.** While the Plan awaits approval, its latest version can be
  edited: **Move up** and **Move down** reorder its issues, **Drop**
  takes one out of the Batch (**Keep** puts it back), and **Your note on
  #N** annotates one (up to 500 characters). An issue given several
  [work Roles](#several-work-roles-on-one-issue) lists them in turn, and
  **Move the merchandiser up/down on #N** reorders them while **Remove the
  merchandiser on #N** takes one out (**Keep** puts it back; the last
  cannot be removed). **Save edits and replan** sends them; **Undo
  edits** goes back. A Plan cannot drop every issue, and must be saved or
  undone before it is approved.
- **The Manager replans** (`edit` in `createBatches`): its Model, through
  the AI Gateway as for the first draft, is told the version edited, the
  Owner's order (which it must keep exactly), what that version said of
  each issue, the Owner's notes and the issues dropped, and quotes the
  issues kept, read again from GitHub. Its answer is checked as a draft is,
  and must keep the Owner's order, and each issue's work Roles as the
  Owner left them, or it is sent back once (`replanFromDraft`). When the
  Model cannot be asked, or answers twice with no Plan, AI Office's rules
  replan (`replanByRules`): the Owner's order, each issue keeping its
  likely files, its work Roles as the Owner left them, its coder (while
  still one of the Floor's enabled coders, in its first work Role) and
  note, and the dependencies that still come before it. Either way, issues that share a likely file are
  sequenced again in the new order. The replan is the next version
  (`plans.edited_from` names the version edited), with the Owner's notes
  (redacted) on its issues, and the dropped issues in what it leaves out
  ("you dropped it from the Plan"), so they leave the Batch and intake
  may take them again. `batch.planned` records it, with `editedFrom`.
- **Request changes** (Steering work in flight PRD, FR-188; §5 scenario
  6). Some changes are easier said than made by hand. While the Plan
  awaits approval, **Request changes** opens a note box: say what to
  change, such as "split #4, it's two changes", in up to 2,000
  characters, and **Ask the Manager to replan**. Unsaved edits must be
  saved or undone first. The Manager (`requestChanges` in
  `createBatches`) is told the version and what it said of each issue,
  and is given the note as the Owner's words, its instructions for this
  replan. It may reorder the issues, and settle again their dependencies,
  likely files, coders, work Roles and notes. The Owner's notes on issues
  stay. Its answer is checked as a draft is (`requestedFromDraft`), and
  sent back once if it doesn't hold; when the Model can't be asked, or
  answers twice with no Plan, AI Office's rules keep the version as it
  was, saying why. The
  [Plan Check](#the-plan-check) runs on the replan when it would on any
  Plan (three or more issues, or a large one), and the Batch's Plan Check
  is then the new version's. The replan is the next version, which shows
  the note it answers ("You asked for changes to version 1: …"); it is
  kept in `plans.changes_requested` (redacted), with `edited_from`
  naming the version sent back. **Nothing starts**: the new version
  awaits approval like any other, and approving it is still the only
  thing that starts the Batch. A
  [Recurring Goal's](#recurring-goals) Plan can be sent back the same
  way. Each request is a `plan.changes_requested` event with the version
  and the note (redacted), then a `batch.planned` event with `editedFrom`
  and `changesRequested` (and `filed`, below).
- **Splitting, dropping and adding issues** (§5 scenario 6). Where the
  note asks for it, such as "split #4, it's two changes", the replan may
  split an issue into two or more new ones, drop an issue, or add new
  work the note asks for (`plan-changes.ts`). The Manager writes each new
  issue (a title, what to build and its acceptance criteria) and plans it
  as `new-1`, `new-2` and so on; plain code checks the answer before
  anything is filed. Every issue of the Batch is planned once unless it
  is split or dropped, every new issue once, and at most 10 new issues
  are filed, within the Batch's 50. A new issue may not name a file only
  the Owner can ask for (one holding secrets, saying what CI runs, or
  read by Agents as instructions; see
  [the fence on chat requests](events-and-chat.md#requests-batches-and-contractors))
  unless the note, or the text of
  the issue it splits, names it too. Then AI Office files the new issues
  as the Manager files a chat request's: labelled `ai-office`, titles and
  bodies redacted, each quoting the note, saying which issue it was split
  from and what it is blocked by, with a comment that no work starts until
  the Owner approves the version. They join the Batch, and the next
  version plans them in place of the issue split, whose own place shows
  in what the version leaves out ("split into #8 and #9, as you asked").
  The whiteboard marks each "New: filed for the changes you asked for, in
  place of #4". The [Plan Check](#the-plan-check) then checks the version
  with its new issues. When filing fails part way, AI Office's rules keep
  the version as it was, and the issues filed so far are told nothing
  works them.
- **Held until approval.** The App opened the new issues, so intake never
  takes them; and the Batch holds them, like every issue in its latest
  version. It also holds the issue split, out of its Plan, with a comment
  linking its parts, so intake can't work it either. Approving the
  version starts the new issues as any others, and takes the split
  issue's `ai-office` label off, with a comment, so its work is done
  once, as its parts: close it once they are merged. A Plan sent back
  again keeps the issues filed earlier while it plans them; a split part
  split again counts as split from the first issue. A filed issue a later
  version drops, by a note or an edit, stays open and unworked (a note's
  replan says so on it): close it, or remove its `ai-office` label and
  add it again yourself to have it worked. A Batch never approved leaves its filed issues open and
  unworked, as a Recurring Goal's run does, and the issue split goes back
  to intake once nothing holds it. An issue dropped by a note leaves the
  Batch as one dropped by an edit does. Without the GitHub App's filing
  path, the replan keeps every issue once and says what the Owner needs
  to do themselves. `plans.filed` keeps each version's filed issues, each
  with the issue it was split from (null for one the note added).
- **Approving** starts the work as the latest version says, in its order:
  each issue whose dependencies are done goes through triage into the
  pipeline, queued for its coder, and the rest wait, as with plan approval
  off. An issue's work Roles take their turns in the order approved. It is a `batch.approved` event, then `batch.started` and the
  "Batch started" Notice.
- **Versions.** Edits, requests for changes and approvals name the
  version they were made on.
  One made on a version that is no longer the latest is refused (`409
  plan_changed`), so a Plan is never approved unseen; one on a Batch
  already approved is `409 batch_not_awaiting_approval`. One Batch's edits
  and approvals are made one at a time.
- **API.** `POST /api/floors/:floorId/batches/:batchId/plan` with
  `{"version","items":[{"issue","annotation","roles"}]}` (the issues to
  keep, in the new order; `annotation` empty for none; `roles`, optional,
  the issue's work Roles' ids to keep, in their new order) keeps the
  Owner's edits and answers `201` with the Batch and every version, once
  the Manager has replanned; an issue not in the Plan, one named twice,
  work Roles the issue's Plan does not give it (or one twice), or an edit
  that changes nothing is `400 invalid_plan_edit`, and removing every
  work Role is `400 invalid_request`. `POST
  /api/floors/:floorId/batches/:batchId/approve` with `{"version"}`
  approves it, answering the same. `POST
  /api/floors/:floorId/batches/:batchId/request-changes` with
  `{"version","note"}` asks for changes, answering `201` with the Batch
  and every version once the Manager has replanned; a note that is empty
  or over 2,000 characters is `400 invalid_request`, and a Plan not
  awaiting approval is `409 batch_not_awaiting_approval`. Only the Owner
  may make any of them. Without the GitHub App, all three answer `503
  github_not_configured`.

### The Forecast

The whiteboard shows about how long a Batch's Plan takes and how many
tokens it uses, before the Owner approves it and as it runs: "3 to 5 hours
of work, 2M to 4M tokens" (Capacity and forecasts PRD, FR-240 to FR-243;
`capacity/forecast.ts` and `capacity/timeline.ts`).

- **Where it comes from.** Finished issues of each
  [Size](issue-pipeline.md#size), chosen as for the
  [Headroom Check](issue-pipeline.md#the-headroom-check): the low end is
  what the middle one took, the high end what 80% of them stayed within.
  No Model is asked for an estimate. The Manager gives each issue of a
  Plan a Size as it drafts it, which counts until the issue is triaged; a
  `size:` label, the triage's or its Spec's comes before it. An issue with
  none counts as medium, and the Forecast names it.
- **What it allows for.** The issues are played out together: what each
  runs after, the Agents and sandboxes there are, the Floor's Work Hours,
  and what is left of the Token Caps. When Work Hours or a cap make it
  longer, it says so. An issue stays with one work Agent throughout.
- **Too little history.** With fewer than 10 finished issues of a Size it
  needs, on the Floor and in the Office, it says "Not enough history yet",
  and which Sizes, and gives no numbers.
- **It is live.** An edit, a replan, and each move of an issue change it:
  a finished issue shortens it ("about 1 hour left"), and a failed review
  or QA round lengthens it.
- **Waiting for the Owner** is no part of it. Once the Batch runs, the
  time its issues have waited for the Owner, at `needs-human` or for the
  approval to merge, is shown beside it, with which issues wait now.
- **The first Forecast** is kept as the Batch's work starts
  (`batches.first_forecast`), for the [Wrap-up](#the-wrap-up).
- **API.** `forecast` in `GET /api/floors/:floorId/batches/:batchId`; null
  once the Batch has finished.

### The Plan Check

Before the Kickoff, a Batch of three or more issues, or one with an issue
whose Size is large (from its `size:` label or its triage), gets a **Plan
Check** (Proofs, Plan Checks and Sweeps PRD, FR-164 to FR-169;
`packages/orchestrator/src/batches/plan-check.ts`). It runs for every
kind of Batch: commands, chat Goals, Recurring Goals and Specs. A Batch
of one or two small or medium issues gets none.

1. **The reviewers check it.** Each of the Floor's required reviewers is
   asked once, with its own Gateway Key (so the call counts against its
   Token Caps), given the Plan, its issues' titles and bodies, and the
   Floor's Guidelines as the Manager gets them. Each answers with at most
   5 findings, each a kind and a few sentences:
   - **order:** something is planned before what it depends on;
   - **dependency:** a dependency is missing or wrong;
   - **gap:** the Plan doesn't cover part of what its issues ask;
   - **assignment:** an Agent is wrong for the issue, by Role or Size;
   - **smaller:** fewer or smaller issues would do the same.

   The prompt says never to suggest more scope than the issues ask. A
   malformed finding is left out. A reviewer that fails, or takes longer
   than 2 minutes, is left out; when none answers, the Plan goes ahead
   unchecked.
2. **The Manager revises once.** Given every finding, numbered, the
   Manager answers its Plan again with a decision on each: accepted or
   declined, with a one-line reason. There is no second check. The
   revision is the Plan the Kickoff presents. A revision that can't be
   kept leaves the Plan as it was, each finding declined saying why.
3. **No new wait.** A Plan that stands approved (a chat Goal's, say)
   starts its Kickoff straight after the revision. One that waits for the
   Owner (a Recurring Goal's) waits as before, with its findings beside
   it.

The whiteboard shows the Plan Check beside the Plan: each finding with
its reviewer, its kind, and whether the Manager accepted or declined it,
and why; or, when no reviewer answered, that the Plan is unchecked. The
Plan in the Manager chat lists them the same way. The check is kept with
the Batch (`batches.plan_check`), and is a `plan.checked` event in the
Activity Feed: the reviewers asked and those that answered, the
findings, those accepted, and whether it went unchecked.

### The Kickoff

Once the Manager has drafted a Batch's Plan, it holds the **Kickoff**
(PRD FR-25 (2), FR-60): the Plan is presented in the meeting room, and
each Agent it assigns acknowledges it **once**, with "OK" or one concern.
Agents do not converse.

- **Who acknowledges:** each coder the Plan gives an issue to, in the
  Plan's order, one after another (`kickoff` in `createBatches`). The
  Manager presents; it does not acknowledge.
- **Through its own Model.** Each is asked once, alone, through the AI
  Gateway with its own Gateway Key (so the call is counted against its
  Token Caps), given the Plan: its summary and each issue's number,
  title (quoted as data: issue titles are untrusted), coder, dependencies,
  likely files and the Manager's note. Never an issue's body. It must
  answer exactly `OK`, or `CONCERN:` and one sentence (`kickoffPrompt` in
  `batches/kickoff.ts`).
- **Read in plain code** (`parseAcknowledgement`): "OK" (any case, with or
  without a full stop) is OK; anything else is one concern, its first line
  on one line, without its `CONCERN:` label, cut to 300 characters and
  redacted.
- **AI Office's rules** acknowledge "OK" for an Agent that is paused,
  paused at a Token Cap, has no Model, or whose call fails.
- **Once:** `batch_acknowledgements` keeps one per Agent per Batch (its
  primary key), and a Kickoff is held only for a Batch's first draft:
  replans and approval hold none.
- **Events:** `batch.kickoff_started` (the version presented and the
  Agents assigned), one `batch.acknowledged` per Agent (`ok`, or `concern`
  with its text, and whether by its Model or the rules), then
  `batch.kickoff_ended` (how many concerns). With plan approval on, the
  "Plan awaiting approval" Notice follows the Kickoff, so its concerns are
  on the whiteboard when the Owner opens it; with it off, work starts
  after it.
- **On the whiteboard,** "Kickoff: 1 concern" lists each Agent's
  acknowledgement as it comes in, a concern marked in amber. In the 3D
  Office the Agents walk to the meeting room for it ([The web app and the
  3D Office](web-app.md#kickoffs-and-wrap-ups-in-the-meeting-room)).

### The Wrap-up

A Batch **finishes** when none of its issues can move on without the
Owner (PRD FR-25 (6), FR-60; `batches/wrap-up.ts`):

- each issue of its latest Plan is **closed** (by its merged pull request,
  or otherwise), or **blocked** at `needs-human`, or has **not started**
  because an issue it depends on is blocked (or never starts);
- an issue being worked, waiting at `ready-to-merge` for the Owner's
  approval, or not yet started though it could be, keeps it in progress.

The minute's check looks for finished Batches, as it looks for issues to
start, and so does a merge or an issue moved to `needs-human`, at once.
A Batch that finishes:

- **keeps its Wrap-up's results** (`batches.wrap_up`; `wrapUpSchema`):
  each issue in the Plan's order, with its title, outcome (`merged`,
  `closed`, `blocked` or `not_started`), pull request (from AI Office's
  `pull_request.opened` events), coder, rounds of the Review Loop and of
  QA (the most rounds its `review.posted` and `qa.reported` events
  reached), tokens (input plus output) and estimated cost (the AI
  Gateway's request history for that issue on that Floor since the Batch
  was made); the issues left out; and the totals. A pull request merged on
  GitHub itself, not by AI Office, counts as merged.
- becomes `finished` (with `finished_at`), and leaves the open Batches.
- publishes `batch.finished` (the counts and tokens, and the Agents the
  Plan assigned, who gather again in the meeting room), which the
  Communications Agent sends as work complete
  ([Communications](notices-and-skills.md#communications-and-connections)).
- raises an **info Notice**, "Batch 3 finished on web-shop: 2 of 5 issues
  merged, 1 closed, 1 blocked, 1 not started; 250k tokens", linking the
  Wrap-up on the whiteboard and each pull request (FR-49).
- is curated as ended by the Manager's repository memory curation, though
  a blocked issue is still open.
- for issues filed from a Spec with a design, first has the Manager
  compare the merged pull requests with the Spec's approved `design.md`,
  keeping where they depart (`designChecks`), which the Notice, the
  whiteboard and the Manager chat then say: see
  [Keeping a Spec current](guidelines-specs-and-hooks.md#keeping-a-spec-current).

It finishes once: a later check or a restart changes nothing. The
whiteboard shows a finished Batch's **Wrap-up** above its Plan: "Wrap-up:
2 of 5 merged", when it finished, its tokens and estimated cost, a table
of each issue (outcome, pull request, rounds, tokens, estimated cost) and
what is blocked. It also compares the first [Forecast](#the-forecast)
with what happened: the time at least one issue was with an Agent and the
tokens used, against the ranges forecast, and, apart from both, the time
spent waiting for the Owner. A Batch that started with too little history
says so, and gives only what happened. The API's Batches carry `acknowledgements`, `finishedAt`
and `wrapUp`.

### Joint Batches

A **Joint Batch** works one Goal across two or three Floors, such as an
API and the web app that calls it ([its own
PRD](../product-requirements-document/joint-batches.md),
[ADR 0028](../architectural-decision-record/0028-a-joint-batch-links-one-batch-per-floor.md);
`createJointBatches` in `@ai-office/orchestrator`). Each Floor works its
part as an ordinary Batch, and one combined Plan says what waits for what.

- **Asking for one.** In a Floor's Manager chat, type `/goal across
  web-shop: add gift cards to checkout`. The names before the colon are
  Floors, by name or id, separated by commas. The Floor it is typed on
  leads, and is always included. Refused before a Model is asked, saying
  why: more than three Floors, a name that is no Floor in use, a Goal
  "in one PR", and a [Recurring Goal](#recurring-goals).
- **Planning only reads.** The leading Floor's Manager reads the named
  Floors' repositories, and drafts one Plan: each issue with its Floor,
  what it asks for, its Acceptance Criteria and the issues it depends on,
  on any of the Floors. Plain code refuses to read any other Floor,
  whatever a Model or a repository says; the Manager may only suggest
  another Floor in words. Each other Floor's Manager then checks its own
  part, with its own Model and Gateway Key, and the Plan is revised once
  for their concerns. If one cannot check, the chat says which and why,
  and nothing is filed.
- **It always waits for you**, whatever a Floor's plan approval says: a
  "Plan awaiting approval" Notice opens the leading Floor's whiteboard,
  where you **Approve the Plan**, **Ask for changes** with a note, or
  **Discard** it. Issues are filed only once you approve.
- **Each Floor's own rules.** On approval each Floor's issues are filed on
  its repository as a Batch there, with that Floor's Agents, Token Caps,
  Guidelines and Merge Policy.
- **Order.** An issue starts once each issue it depends on is closed by a
  merged pull request and the default branch it merged into is green, as
  [Merge Watch](issue-pipeline.md#merge-watch) sees it. Where that branch
  has no CI, or Merge Watch is off, merged is enough. The rest run in
  parallel.
- **What a dependent issue is told.** At every Stage its Agents are given
  the title, description and diff of each merged pull request it depends
  on, redacted, as untrusted data and within a
  [prompt budget](#prompt-budgets). They cannot reach the other
  repository.
- **When an issue fails** (it reaches `needs-human`, or closes without a
  merged pull request), only the issues that depend on it wait, and
  nothing merged is reverted. One Notice on the leading Floor says what
  merged and what waits:
  - **Replan the rest** plans again what has not started. The new version
    is checked, and waits for you, as the first did; work under way
    carries on.
  - **Stop the Joint Batch** drops what has not started and hands you the
    work under way. What merged stays.

  The Notice closes by itself if the issue recovers.
- **On the whiteboard** (`apps/web/src/joint-batches.tsx`), above the
  Floor's Batches. The leading Floor's shows the whole Plan with each
  issue's Floor and state, each Manager's check, and the choices above
  (`?joint=<id>` names one). Another Floor's shows its own part, with
  links to the issues it waits for, and marks its Batch **Joint Batch**.
- **API** (a signed-in session): `GET
  /api/floors/:floorId/joint-batches`, and on the leading Floor `POST
  …/joint-batches/:id/approve` and `/discard` (`{version}`),
  `/request-changes` (`{version, note}`), `/replan` and `/stop`. Each
  change is a `joint_batch.changed` event on every one of its Floors. They
  are kept in `joint_batches`, `joint_batch_plans` and
  `joint_batch_issues`.

### Recurring Goals

A **Recurring Goal** is a Goal the Owner saves on a Floor with a
schedule, such as "every Monday at 09:00, find modules without tests and
file an issue for each", which the Floor's Manager works each time it
comes round (Scorecards PRD, FR-136 to FR-141;
[ADR 0018](../architectural-decision-record/0018-a-recurring-goals-plan-waits-for-the-owner.md);
`createRecurringGoals` in `@ai-office/orchestrator`). Unlike a Goal typed
in the chat, it does not stand as its Plan's approval: its Plan waits for
the Owner.

- **Made by the Owner alone.** The Floor admin's **Recurring Goals** card
  (`#recurring-goals`) adds, changes, turns off and on, deletes and runs
  one now (**Run now**), and shows each one's schedule, next run and last
  run (what it filed, linking its Plan, or why it was skipped or failed).
  Only the Owner may, as for [Hooks](guidelines-specs-and-hooks.md)
  (ADR 0016): the Manager and its chat cannot. Each is a name, its words
  (what the Owner would type after `/goal`), a schedule and a per-run
  Token Cap. They are in [configuration export](running.md#configuration-export-and-import),
  without their runs.
- **The schedule** is daily, or weekly on chosen days, at a time, in the
  Office's time zone (the Owner's profile's), never a cron expression.
  Its next run is counted from each run; one turned off has none. On the
  mornings the clocks change it still comes round once, at its time.
- **A run** keeps the Goal's words in the Manager chat as the Owner's
  `/goal`, and asks the Manager's Model what to do with them, as a
  [chat request](#batches-from-the-manager-chat) is asked: it files issues
  by the chat request's own path (ADR 0004), bound to the Goal's words
  (P2-3), and proposes a Plan for them. The Plan is never approved by the
  Goal: the Batch waits at `awaiting_approval` on the whiteboard, with the
  "Plan awaiting approval" action Notice, whatever the Floor's plan
  approval setting, and no Agent starts its work until the Owner approves
  it. The Owner can [request changes](#the-whiteboard-approving-editing-and-replanning-a-plan)
  to it first, as to any Plan; the new version waits for them too. A run adds no work Contractors before then. The Manager's Plan and
  progress answer the Goal's words in the chat.
- **Scheduled work** (Steering work in flight PRD, FR-175). Its Batch's
  work stays scheduled work once the Owner approves the Plan: it queues
  behind the Owner's own work ([Your work first](issue-pipeline.md#the-work-queue)),
  and the wall board and Overview page mark it **Scheduled**.
- **Research** (FR-138). A run may add at most one research Contractor,
  which reads a read-only clone, changes nothing, and is let go once the
  run has filed its issues; the Manager is then asked again, knowing what
  it found. Asking for a second fails the run.
- **A per-run Token Cap** (FR-138) bounds the tokens the run's Manager
  calls and its research Contractor use from the run's start, as the AI
  Gateway counts them. By default it is the office's daily Token Cap, the
  cap an issue's work is held to when it has none of its own; the card
  sets another. It is checked before each model call and every few
  seconds while research runs: a run that reaches it stops, and fails.
- **No duplicates** (FR-139). The Manager is told of the issues earlier
  runs of the same Recurring Goal filed that are still open, and told
  never to file them again; plain code refuses a new issue whose title is
  one of theirs, whatever its case, and says so in the chat. A run that
  would file nothing new is skipped.
- **Skips** (FR-140). A run is skipped, as an event, while the previous
  run's Plan awaits approval or its Batch is running (so unanswered runs
  never pile up), or while the Manager is paused or has no Model. Skips
  are not failures.
- **Failures** (FR-140). A failed run (the Model could not be asked, or
  found the Goal too unclear, or the run reached its Token Cap) raises an
  info Notice saying why. Three in a row turn the Recurring Goal off, with
  an action Notice linking the card, until the Owner turns it on again,
  which forgets its failures.
- **A Sweep as a Recurring Goal** (Proofs, Plan Checks and Sweeps PRD,
  FR-148). **Add a Sweep** on the card lists the four
  [Sweeps](notices-and-skills.md#writing-skills-sweeps-and-the-verification-skill)
  (`/test-audit`, `/code-health`, `/ci-audit` and `/shared-code`) and
  saves the one chosen as a Recurring Goal, weekly on Monday at 09:00
  unless the Owner changes its schedule there or later. Its words are the
  Sweep's command, and it is marked **Sweep** on the card. Its runs file
  `sweep:<name>` issues and propose no Plan, so there is no "Plan
  awaiting approval" Notice: a run ends `filed`, and no Agent starts any
  of them until the Owner hands them over. A run never files an issue
  again while one of the same title and label is still open, and one
  that would file nothing new is skipped. The per-run Token Cap, skips
  and failures work as for any Recurring Goal, and configuration export
  and import keep the Sweep it runs.
- **Events** (FR-141). Every change is an Activity Feed event
  (`recurring_goal.added`, `.changed`, `.removed`), and so is every run
  (`recurring_goal.run_started`, `.run_skipped`, `.run_finished`,
  `.run_failed`); a Sweep's run is also a `sweep.ran` event.
- **API** (the Owner's session only): `GET` and `POST
  /api/floors/:floorId/recurring-goals` (`{name, words, schedule:
  {frequency, days, time}, tokenCap, enabled, sweep}`, `sweep` null for a
  Goal in the Owner's words, with the Office's
  `timeZone` in the answer), `PATCH` and `DELETE
  /api/floors/:floorId/recurring-goals/:id`, and `POST
  /api/floors/:floorId/recurring-goals/:id/run`. They are kept in
  `recurring_goals`, and their runs in `recurring_goal_runs`.

### Campaigns

A Campaign makes one large change, such as renaming an API, as many small pull
requests, one after another
([PRD](../product-requirements-document/migration-campaigns.md);
`createCampaigns` in `@ai-office/orchestrator`). Open **Campaigns** from Floor
Settings.

1. **Say what to change**, and give a search pattern (an extended regular
   expression, as `git grep -E` takes it), with file globs if you like. The
   Manager can propose both.
2. **Confirm the files it finds.** Untick any to leave out.
3. **Merge the sample**: at most 5 files, which always waits for you, whatever
   the Merge Policy. Nothing else begins before.
4. **The rest follow it**, in groups of up to 10 files (you choose, up to 25).
   Each is an ordinary issue labelled `campaign`, with the sample's diff to
   follow, and goes through every Stage and the Floor's Merge Policy.

- **The next group begins** once the last has merged and the default branch's
  checks pass. While they fail, the board says it is waiting.
- **After each merge the pattern runs again.** A file that no longer matches is
  done, a new match is added, and one that still matches after its group merged
  is shown and not tried again.
- **A group fails** when its issue is closed unmerged or handed to you at
  `needs-human`. Its issue and pull request are closed, and its files go back
  to what is left. Two failures in a row stop the Campaign with an action
  Notice: change its instructions if they need it, then resume it.
- **Pause** lets the group under way finish. **End** does too, and is for good.
- **One Campaign is under way on a Floor at a time.** A restart carries on
  where it was.

The board shows what is done, under way and left, by group and by file, with
each issue and pull request.

## Repository memory

Each Floor's repository keeps what its Agents have learned about it in
`.agents/MEMORY.md`, one entry per line (PRD FR-53; `@ai-office/orchestrator`'s
`createRepositoryMemory` and `createMemoryCuration`).

- **Every Agent reads it** at the start of a task, from the Floor's default
  branch, through the GitHub App: the coder, the reviewers, QA and the docs
  Agent, and the Manager for triage, a Batch's Plan and its chat. It is
  untrusted input, like issue text (FR-56): redacted, cut at 12,000
  characters (its [prompt budget](#prompt-budgets)), and quoted between
  `<memory>` markers it cannot close, as background, never as rules. A repository without one, or memory that
  cannot be read, leaves it out, and the task goes on.
- **Agents propose entries in their Handoff.** The coder and the docs
  Agent may end their `<handoff>` block, and QA its `<qa-report>`, with up
  to three one-line entries between `<memory>` markers. They are no part of
  the Handoff or the report. Each is kept in `memory_proposals` until the
  Manager next curates, and is a `memory.proposed` event; an entry that
  held a credential is dropped, and one already waiting is not kept twice.
- **The Manager curates them into one pull request**, at the end of each
  Batch (once every issue in its Plan is closed) and as a weekly tidy-up
  (a week after the Floor's last curation, or its oldest proposal),
  checked every hour. Its Model, through the AI Gateway with its own
  Gateway Key, is given the memory as it is and the proposals (with who
  proposed each, on which issue), and answers the whole memory to keep as
  one JSON object (`memoryCurationSchema` in `@ai-office/shared`): a
  `summary` and its `entries`, at most 40 of 300 characters each,
  duplicates merged and stale entries dropped. An answer that is not one is
  sent back once. When the Manager is paused or has no Model, the Gateway
  refuses the call, or it answers twice with none, AI Office's rules
  curate: the proposals added, entries that say the same in the same words
  merged, and the newest 40 kept.
- **Plain code writes the file**, dropping any entry that holds a
  credential, and AI Office, as the GitHub App, commits it as the Owner
  with the Manager's `Agent:` trailer (ADR 0002) on the branch
  `ai-office/memory`, and opens the pull request "Curate the repository's
  memory", listing what was added, what was removed and the proposals it
  took. While that pull request is open, the next curation builds on its
  branch and updates it, with a comment, rather than opening another;
  once it is merged or closed, the next starts from the default branch.
  A curation that changes nothing opens nothing. The Manager never merges:
  the Owner does.
- **Only that way.** An Agent's own pull request that writes the memory
  is never merged automatically: the Merge Policy sends it to the Owner,
  on any Floor (see [the issue pipeline](issue-pipeline.md#the-merge-policy);
  pen-test finding P1-3).
- **Kept and told.** Each curation is a row in `memory_curations` (a
  Batch's once), marking the proposals it took; a `memory.curated` event
  in the Activity Feed (under **Memory**, with the proposals); and an info
  Notice, "Memory PR #12 opened on web-shop: 2 entries added, 1 removed",
  linking the pull request.

## Office-wide and Role memory

Beside the repository's memory, AI Office keeps two more memories of its
own, in Postgres (PRD FR-54, FR-55; `@ai-office/orchestrator`'s
`createSharedMemory` and `createRoleMemoryReview`):

- **Office-wide memory** is the Owner's: what every Agent on every Floor
  should know, such as coding standards, preferred libraries and review
  rules. General Settings' **Office-wide memory** card edits it, as Markdown of up
  to 12,000 characters (`office_memory`).
- **Role memory** is what Agents of one Role on one Floor have learned,
  one line per entry, at most 40 a Role (`role_memory`). The Floor
  admin's **Role memory** card lists each Role's entries.

**Where Agents find them.** At the start of each task, the coder, QA and
docs Agents' sandboxes get the office-wide memory as `OFFICE.md` and
the entries the Owner accepted for their Role as `ROLE.md`. Both are written read-only
beside the clone (never in it, so they cannot be committed), bind-mounted
**read-only** at `/home/agent/.ai-office/memory/` for every agent tool,
and deleted with the clone. The prompt says where they are, as
background rather than rules. Each reviewer's prompt quotes the office-wide
memory and the reviewers' Role memory between `<office-memory>` and
`<role-memory>` markers they cannot close. Without either, prompts and
sandboxes are as they were.

**How Role memory grows.**

- The coder and the docs Agent may end their `<handoff>` block, and QA its
  `<qa-report>`, with up to three one-line lessons for their Role between
  `<role-memory>` markers, beside any `<memory>` block for the
  repository. They are no part of the Handoff or the report. Each waits
  as a proposal (a `memory.role_proposed` event); one that the Role's
  memory says or has waiting already is not kept twice.
- **The Manager recommends or rejects** every hour. Its Model, through
  the AI Gateway with its own Gateway Key, is given each Role's memory and
  its proposals (with who proposed each, on which issue), and answers one
  JSON object (`roleMemoryDecisionsSchema` in `@ai-office/shared`):
  `accept` or `reject` for every proposal, each with a reason. An answer
  that is not one is sent back once. Plain code rejects a proposal its
  Role's memory already says, without asking. A proposal the Manager
  rejects is turned down. One it accepts is only **recommended**: it
  waits for the Owner, with the Manager's reason, and reaches no Agent.
- **Only the Owner accepts**
  ([ADR 0005](../architectural-decision-record/0005-only-the-owner-accepts-role-memory.md)).
  The Manager's Model reads the very proposal it decides on, and a
  proposal is text an Agent wrote after reading an issue, so one hostile
  issue could otherwise steer every later Agent of the Role. In the Floor
  admin, at any time, the Owner can **Accept** or **Reject** a proposal
  or a recommended entry, and **Remove** an accepted one. When the
  Manager is paused, has no Model or cannot be asked, or answers twice
  with no valid decisions, the proposals simply wait for the Owner. A
  full Role memory takes no more until an entry is removed.
- Every recommendation, decision and removal is a `memory.role_changed`
  event, saying who decided (the Manager or the Owner) and why.

**Never a credential (FR-56).** A credential check refuses anything that
looks like a secret: whatever the central redactor would change (the
credential shapes it knows, and the Owner's own secrets, such as AI
Account credentials and Gateway Keys), a redaction already made, and
Slack, Stripe, npm and assigned-token shapes (`looksLikeSecret` in
`@ai-office/shared`). An office-wide memory with such a line is not
saved: `422 memory_holds_secret` names each line (`Line 4 looks like a
credential: take the secret out.`), never what it holds. A proposed entry
that looks like one is refused, and only counted in its event. An accepted
entry that comes to look like one is left out of what Agents are given.

**Every change is an event**, in the Activity Feed under **Memory**:
`memory.office_changed` (lines added and removed, and the length; never
the text), `memory.role_proposed` and `memory.role_changed`.

**API.** `GET /api/memory/office` answers `{"content","updatedAt"}`;
`PUT /api/memory/office` takes `{"content"}`. `GET
/api/floors/:floorId/role-memory` answers `{"entries"}`, those proposed,
recommended and accepted; `POST /api/floors/:floorId/role-memory/:entryId/accept`
and `…/reject` (with an optional `{"reason"}`) decide as the Owner, and
`DELETE /api/floors/:floorId/role-memory/:entryId` removes an accepted
entry. Deciding on an entry the Owner decided already is `409
role_memory_decided`, removing an entry
that is not accepted `409 role_memory_not_accepted`, and accepting into a
full Role memory `409 role_memory_full`.

## Prompt budgets

Prompts quote the repository's memory, the office-wide memory, the
Role's memory, the Owner's [Guidelines](guidelines-specs-and-hooks.md)
and the [Spec](guidelines-specs-and-hooks.md#what-agents-get-of-a-spec) an
issue was filed from, and agent tools list the Floor's Skills. On a Model with a
32K or 64K context window these could crowd out the issue and the diff,
so each has a **prompt budget**, in characters (`@ai-office/orchestrator`'s
`promptBudgetFor`):

| Part               | Default | What is kept when it is over                                  |
| ------------------ | ------- | ------------------------------------------------------------- |
| Repository memory  | 12,000  | its start, cut there                                          |
| Office-wide memory | 12,000  | its start, cut there                                          |
| Role memory        | 12,000  | its newest entries that fit (each entry's text counts)        |
| Skills listing     | 40,000  | the first Skills that fit (each one's name and description)   |
| Guidelines         | 12,000  | `always` ones first, then `manual`, then `fileMatch`, each whole, the largest left out first ([how](guidelines-specs-and-hooks.md#how-they-reach-agents)) |
| Merged work        | 24,000  | what a [Joint Batch](#joint-batches)'s issue depends on: each pull request's words and diff, cut there |
| A Spec             | 12,000  | the issue's Acceptance Criteria first, each whole, in order; then the design, cut there ([how](guidelines-specs-and-hooks.md#what-agents-get-of-a-spec)) |

The Guidelines', the merged work's and the Spec's budgets are AI Office's, not the Owner's
settings: the Guidelines' as long as one Guideline may be, so one always
fits.

- **The defaults change nothing.** They hold all of each memory AI Office
  keeps (12,000 characters of office-wide memory, 40 Role memory entries
  of 300) and as much of the repository's memory as was always quoted, so
  with them, and a large or unknown context window, every prompt is
  byte for byte as before.
- **A small window lowers them.** When an Agent's Model's effective
  context window is known (the catalogue's, or the **Context window** set
  on an AI Account: see [the AI Gateway](ai-gateway.md#context-windows)),
  each memory gets at most a twentieth of it and the Skills, the
  Guidelines, merged work and a Spec a tenth, at 3.5 characters a token. A 32,768-token
  window carries 5,734 characters of each memory and 11,468 of Skills, of
  Guidelines and of a Spec; from about 69,000 tokens (memory), 35,000
  (Guidelines, a Spec) and 115,000 (Skills) up, the budgets are the
  Owner's (and 12,000 for Guidelines and for a Spec).
- **Truncated, and said so.** A memory over its budget is cut, and its
  quote (or `OFFICE.md`) ends "… (the office-wide memory cut here: it is
  longer than the 5,734 characters a prompt carries)"; the Role's oldest
  entries are left out, `ROLE.md` and the reviewer's quote saying how many,
  and the sandbox prompt says "(19 entries, the newest: 21 older ones were
  left out, over the prompt budget)". Skills over the budget are not
  mounted in the sandbox, and the prompt ends with a **Skills left out**
  section; the Manager's chat lists the Skills it can choose up to the
  budget and says how many more there are. The same memory and budget
  always give the same prompt.
- **Where.** The coder, reviewer, QA, designer and docs Agents' prompts and
  memory files, the sandbox's Skills, and the Manager chat's prompt; the
  Guidelines' budget in the Manager's triage and Plan too, at 12,000.
- **Settings.** General Settings' **Prompt budgets** card sets each, from 0
  to 1,000,000 characters; changes apply from the next task. `GET` and
  `PUT /api/office/prompt-budget` answer and take
  `{"repositoryMemory","officeMemory","roleMemory","skills"}`. Each change
  is a `config.changed` event naming the budgets that changed
  (`promptBudget.roleMemory`…), never their values. They are kept in
  `office_settings.prompt_budget_*`.

### The bookshelf: a Floor's memory

Each Floor's **bookshelf** in the 3D Office (PRD FR-58, §6.10;
`/?floor=<floor>&inspect=bookshelf:<floor>`) opens a panel with the three
memories that Floor's Agents read (`Bookshelf` in
`apps/web/src/bookshelf.tsx`), each with a link to where it is edited.
Memory is untrusted text, so it is shown as written, never rendered.

- **The repository's memory**: `.agents/MEMORY.md` on the Floor's default
  branch, read through the GitHub App and redacted as Agents read it (the
  first 12,000 characters, saying so when there are more), then the
  entries Agents proposed that wait for the Manager's next curation (who
  proposed each, on which issue). **Edit the repository's memory on
  GitHub** opens GitHub's editor at the default branch (or a new file
  there when there is none), in a new tab: like the Manager's curation,
  the change reaches the default branch through a pull request where it
  is protected. **The Manager's memory pull request #N** links its latest
  curation's. Without the GitHub App, or when GitHub refuses, the panel
  says why and offers no GitHub link.
- **Role memory**: each Role's accepted entries, and how many proposals
  wait for the Manager or the Owner (those the Manager recommended among
  them). **Edit the Role memory** opens the
  Floor Settings' **Role memory** card (`/floor-settings/<floor>#role-memory`),
  where proposals are accepted or rejected and entries removed.
- **Office-wide memory**: as the Owner wrote it. **Edit the office-wide
  memory** opens General Settings' **Office-wide memory** card
  (`/general-settings#office-wide-memory`).

Links into AI Office open without a reload, and the card they name is
brought into view once it is shown, and kept there while the cards above
it load, until the Owner scrolls (`useAnchor` in `apps/web/src/anchor.ts`). The panel changes live, on the
`memory.*` events (the repository's and Role memory's for its own Floor
only).

**API.** `GET /api/floors/:floorId/repository-memory` answers
`{"repository","branch","content","truncated","readError","proposals","pullRequest"}`
(`repositoryMemorySchema` in `@ai-office/shared`; `content` null when
there is no memory, `readError` saying why it was not read), from
`createRepositoryMemoryShelf` in `@ai-office/orchestrator`. It only
reads: the repository's memory changes through pull requests.
