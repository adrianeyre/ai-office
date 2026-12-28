# The issue pipeline

From issue to merged pull request: intake, triage, routing between work Roles, sandboxes, reviews, QA, the designer, docs, the Merge Policy and the Manager's watchdog. Part of the [AI Office guide](README.md); back to the [README](../../README.md).

## Issue intake and the pipeline

With the GitHub App configured, the server checks every Floor in use for
open issues labelled `ai-office`, every 60 seconds (PRD FR-8). Each one
not yet in the pipeline is triaged by the Floor's Manager
([below](#triage)). Once it is clear enough to work, it is labelled
`needs-work`, recorded as `issue.picked_up`, and queued for an Agent.

- **Only the Owner's issues.** Issue text is untrusted. An issue opened
  by anyone else is ignored unless the Owner applied the `ai-office`
  label personally: the latest `labeled` event for it must be the
  Owner's. The Owner is GitHub user `adrianeyre` by default. Issues the
  GitHub App filed from a Grilling Session are ignored here too: they
  wait for the Owner to hand them to the Manager as a Batch. So are the
  issues the Manager files for a request in its chat: they enter work
  only through that request's
  [Batch](batches-and-memory.md#batches-from-the-manager-chat).
- **Only the text the Owner approved.** Anyone who can edit an issue can
  change it after the Owner labelled it. So every Agent, and the
  Manager's triage and Plans, work the version of its title and body the
  Owner approved, never whatever it says now (pen-test finding P1-5).
  That is the latest version the Owner wrote, or the GitHub App (an issue
  AI Office filed), or anyone wrote before the Owner's latest `ai-office`
  label. GitHub keeps each version of an issue (its edit history, read
  through its GraphQL API, and its renamed events). An edit by anyone
  else after the label is not worked until the Owner removes the
  `ai-office` label and adds it again. An issue whose approved version
  cannot be told (edited in the same second as the label, or deleted from
  its history) is not worked either: intake ignores it, a Batch leaves it
  out, and a Stage that meets one fails with that reason.
- **Settings.** General Settings' **Intake** card sets the Owner's GitHub login
  and the interval, from 10 seconds to an hour (`GET` and `PUT
  /api/office/intake`). Changes apply from the next check, without a
  restart.
- **Labels.** Intake creates the pipeline's labels on each Floor's
  repository if they are missing: `ai-office`, the stages,
  `in-progress`, and the [Merge Policy](#the-merge-policy)'s overrides,
  `ai-office:auto-merge` and `ai-office:manual`.
- **Batches.** An issue an open [Batch](batches-and-memory.md#batches-and-plans) holds, waiting
  for its Plan's approval or for the issues it depends on, is left for
  the Batch to start, labelled `ai-office` or not.
- **Webhooks (optional).** When GitHub can reach AI Office, the GitHub
  App's webhooks make it act at once rather than at the next check;
  the checks carry on regardless, in case a delivery is lost. General Settings'
  **GitHub webhooks** card turns them on with the App's webhook secret
  (`GET` and `PUT /api/office/webhooks`), which is kept sealed with
  `ENCRYPTION_KEY` and never sent back. GitHub delivers to `POST
  /api/github/webhooks`, which needs no session: a delivery is believed
  only when its `X-Hub-Signature-256` matches the secret, checked over
  the raw body, and is refused with `401` otherwise (a `404` while
  webhooks are off). A sender whose deliveries fail that check 20 times
  in ten minutes is refused with `429`, unverified and unlogged, until
  ten minutes after its first; a delivery that verifies, or saving the
  card, forgets its failures. A signed delivery about a Floor in use
  starts:
  - **intake**, for an issue opened, reopened, labelled, edited or
    transferred, and for a pipeline label deleted or renamed (which
    intake then creates again);
  - **the Batches' check** for issues whose dependencies are done, for
    an issue or pull request closed;
  - **the [Merge Policy](#the-merge-policy)'s look at CI**, for any
    other pull request change, a check run or a check suite, if it is
    waiting for CI on that Floor;
  - **[Merge Watch](#merge-watch)'s look at the default branch**, for a
    push, a pull request closed, a check run or a check suite;
  - **a `repository.changed` event**, for a push, a pull request change,
    a check run or a check suite, on which the
    [Branches page](events-and-chat.md#the-branches-page) reads the
    Floor's branches again;
  - **[Owner Comments](#owner-comments)**, for a comment written on an
    issue or pull request, a review submitted, or an inline review
    comment written. An edit or a deletion starts nothing.

  A webhook only says when to look: intake and the pipeline still read
  the issue and its labels from GitHub, so a delivery's payload is
  trusted no further than its signature. The one thing read from it is
  a comment's author and its text as created, which GitHub signed. A delivery is acted on once:
  GitHub signs the body but not `X-GitHub-Delivery`, so AI Office
  remembers the SHA-256 of each body it took (the last 10,000, in
  memory), and the same body again is answered `202` and starts nothing,
  whatever delivery id it carries. Setting the App up for them is
  in [setting up the GitHub App and your Floors](../processes/setting-up-a-floor.md#webhooks-optional).

The labels on GitHub are the source of truth for where an issue is
(FR-18). `createPipeline` (in `@ai-office/orchestrator`) reads them
before every move, applies the move on GitHub, and records it as
`issue.label_changed`:

```text
needs-work → needs-review → needs-qa → needs-docs → ready-to-merge
     ↑______________|____________|                         |
                    ↑______________________________________|
any stage but needs-human → needs-human
```

- The first four labels are the four Stages' (work, review, QA and docs;
  [ADR 0003](../architectural-decision-record/0003-roles-are-data-on-four-fixed-stages.md)).
  An Agent works issues at its Role's Stage, whatever the Role is called.
- A Floor without an Agent in the QA or docs Stage skips it. A reviewer,
  QA or a designer sends an issue back to `needs-work`. The
  [Merge Policy](#the-merge-policy) sends one back to `needs-review` when
  commits were pushed after its reviewers approved it, and their approval
  then brings it straight back to `ready-to-merge`.
- A stage may be worked by more than one Role in turn, on its one label
  (ADR 0003; `stageRoles`): at `needs-qa`, the QA Stage's Agents, then a
  [designer](#the-designer) on a Floor with one. The designer is the
  built-in work-Stage Role; this design review at `needs-qa` is the one
  piece of work the pipeline gives a Role by name.
- `needs-work` was `needs-code` before Roles were data. AI Office renames
  the old label on each Floor's repository as it starts (see
  [Labels AI Office creates](../processes/setting-up-a-floor.md#labels-ai-office-creates)).
- Review cannot be skipped. Only the Owner moves an issue out of
  `needs-human`, on GitHub. Any other move is refused with
  `illegal_transition`.
- An Agent holds an issue with `in-progress` while it works it, and
  moving on releases it. An issue with two stage labels is refused
  rather than guessed at.

### Request inbox

Issues other people open wait in an inbox on their Floor, in Floor Settings
under **Request inbox**
([PRD](../product-requirements-document/request-inbox.md),
[ADR 0029](../architectural-decision-record/0029-the-owner-adopts-other-peoples-issues-in-their-own-words.md)).
Agents are never given their text, nor their titles in the Manager's list of
open issues.

- **Adopt one** by writing the title and description yourself. AI Office files
  that as a new issue, labelled `ai-office`, and works it like any of yours.
  The original is left as it is.
- **The reporter** gets one comment with the new issue's number, unless you
  switch it off as you adopt.
- **Dismiss** several together by ticking them. Nothing is posted, and they do
  not come back.
- **Labelling an issue `ai-office` yourself** still hands it over as written,
  and takes it out of the inbox.

### Security alerts

GitHub raises alerts for vulnerable dependencies and, where code scanning
runs, for flaws in the code. Once an hour AI Office reads the open ones on
each Floor's repository and files an issue for them, most severe first
([PRD](../product-requirements-document/security-alerts.md)).

- **Choose the severities** in Floor Settings, under **Security alerts**.
  Critical and high are ticked to begin with. Tick none to file nothing.
- **Alerts for one package share an issue**, as do code-scanning alerts for
  one rule in one file. A later one is added as a comment.
- **They wait for you.** An issue is labelled `security-alert` and
  `severity:<level>`. Label it `ai-office` to have it worked.
- **When its alerts close on GitHub**, the issue is closed with a comment, or
  only commented on if work has started.

Reading alerts needs two optional permissions,
[Dependabot alerts and Code scanning alerts](../processes/setting-up-a-floor.md).
The same card says which is missing.

### Dependency Upkeep

Once a week, a Floor that turns it on gets one pull request of tested npm
upgrades, which only you merge
([PRD](../product-requirements-document/dependency-upkeep.md);
`createDependencyUpkeep` in `@ai-office/orchestrator`).

- **Turn it on** in Floor Settings, under **Dependency Upkeep**, with a day
  and time. **Run it now** does this week's early. A Floor gets one a week at
  most, and none while the last is open.
- **What it upgrades:** the packages in the repository's `package.json` files,
  to the newest minor or patch version that is at least 7 days old. Below 1.0,
  a minor version counts as major.
- **Security Alerts:** a fix comes first and links its issue. A package whose
  alert is being worked is left out.
- **One issue, labelled `dependency-upkeep`**, goes to the coder, who makes
  each upgrade in turn and undoes any that cannot pass. The pull request says
  what changed, what had to be fixed, and what was left out and why. Whether an
  upgrade was made is read from the branch, not from what the coder says.
- **Major versions** are listed, not made. **File an issue** makes one that
  waits for you.
- **It is never merged automatically**, whatever the Merge Policy or labels
  say. AI Office knows it by its own record, so taking a label off changes
  nothing.

Versions come from npm's registry and release notes from GitHub, asked with
nothing but the package's name. Release notes are untrusted: the coder gets
them redacted, cut short and quoted. Packages in a pnpm catalog, or from a
registry of the repository's own, are left out.

### Triage

Before work starts on one of the Owner's issues, the Floor's Manager
checks it is clear enough to work, and sets its priority (PRD FR-23;
`createTriage` in `@ai-office/orchestrator`):

- **Clear enough to work** means acceptance criteria are present (as a
  list, or unmistakably in the text) and the scope is bounded: one change
  one Agent can finish in one pull request.
- **Its priority** is `high`, `normal` or `low`. The work queue starts
  higher-priority issues first within a Floor's priority ([below](#the-work-queue)).
- **The Decision Model judges first, while it is on** and the Manager is
  not paused (FR-17; see
  [The Decision Model](ai-gateway.md#the-decision-model)): Jev is asked,
  with the Manager's own Gateway Key, whether the issue is clear (yes when
  it is at least 50% likely to be), how soon to work it, and what it most
  lacks, which becomes the Owner's question (its acceptance criteria, what
  to build, or where the work stops). The comment says the Manager triaged
  it with the Decision Model, and how likely Jev found it clear. When Jev
  cannot be asked, the Manager's Model judges, as below.
- **The Manager's Model judges** otherwise, through the AI Gateway with the
  Manager's own Gateway Key, so the call is attributed to the Manager and
  the issue and counts against the Manager's Token Caps. Its prompt quotes
  the issue as untrusted text, redacted first (a credential pasted into
  an issue never reaches a model), and its answer must be one JSON object
  (`triageVerdictSchema` in `@ai-office/shared`): `clear`, `priority`, its
  [`size`](#size), a `reason`, and the `questions` an unclear issue asks (1
  to 5). An answer that is not one is sent back once.
- **Plain code decides what it can.** An issue with no description is
  unclear, and no model is asked. An issue the GitHub App filed from one
  of the Floor's [Specs](guidelines-specs-and-hooks.md#filing-a-specs-issues)
  is clear by construction, at `normal` priority, and no model is asked
  either, not even the Decision Model. When the Manager's Model cannot be asked
  (the Manager is paused or has no Model, or the Gateway refuses the
  call, say at a Token Cap or with no AI Account), or it answers twice
  with no valid triage, AI Office's own rules judge: clear, at `normal`
  priority, only when the issue lists acceptance criteria (a line naming
  them, or a task list).
- **A clear issue** goes into the pipeline at `needs-work`.
- **An unclear issue waits**, out of the pipeline and with nothing
  queued. The Owner gets an action Notice, "Unclear issue needs your
  input: #N …", linking the issue and the Manager, and the issue gets a
  comment with the Manager's reason and questions. Later checks leave it
  alone, asking no model, while its title and body are unchanged.
- **The Owner answers by replying with `@ai-office`.** An
  [Owner Comment](#owner-comments) on the waiting issue, such as
  "@ai-office GBP throughout", is the Owner's answer (Steering work in
  flight PRD, FR-183). Once AI Office sees it (as its webhook arrives,
  or at intake's next poll), the App reacts 👀 and triage runs again,
  with the answer after the issue's text, labelled as the Owner's: the
  Manager's prompt quotes it, redacted, under "The Owner's answers"; Jev
  and AI Office's rules read it as part of the text. The issue's text is
  still the version the Owner approved (P1-5): an edit by someone else
  since is not read, and an issue with no approved text is not triaged
  again (the App replies saying why). A reply without the prefix, or by
  anyone else, changes nothing.
- **Answers add up.** Each answer is kept with the issue's triage
  (`answers` in `issue_triage`), and every later triage reads them all,
  oldest first, whether an answer or an edit started it. When the answer
  leaves the issue unclear, the comment asks the new questions and the
  Notice stays on the board; the issue waits for the next answer. Once it
  is clear, the Notice is taken off the board and intake picks the issue
  up at once.
- **Once the Owner edits it** (its title or body), the next check triages
  it again, and the earlier Notice is taken off the board.
- **Work it as it is**, the Notice's action, has the issue picked up as
  it is at the next check, at the priority the Manager set.

#### Duplicate check

Before the Manager judges an issue, AI Office checks that it is not asked
for, or done, already
([Duplicate check PRD](../product-requirements-document/duplicate-check.md),
FR-309 to FR-315; `createDuplicateCheck` in `@ai-office/orchestrator`):

- **What it is compared with.** The Floor's other open issues, and the
  latest 100 commits on the default branch, each with its merged pull
  request. Plain code shortlists the closest five of each by the words they
  share. With nothing on the shortlist, no model is asked.
- **What counts.** The Manager's Model, with the Manager's own Gateway Key,
  names one only if finishing it leaves nothing to do on this issue.
  Overlap is not enough. The issues are quoted to it as untrusted text,
  redacted, and an answer that names anything not shortlisted is ignored.
- **A flagged issue waits**, out of the pipeline. An action Notice, "#40
  looks like a duplicate of #12" or "#41 looks already fixed by pull
  request #38", links the other and gives the reason, and an
  `issue.flagged` event records it. AI Office never closes, labels or
  comments on an issue because of it: closing it is yours to do on GitHub.
- **Not a duplicate** or **Not fixed yet**, the Notice's action, has the
  issue triaged at once. That pair is never flagged again, whichever of the
  two is triaged next (`dismissed_matches`). Editing the issue has it
  checked again, and so does closing the issue it repeats.
- **Two copies never wait on each other.** An older issue always counts. A
  newer one counts only once triage has let it through.
- **Issues made together are never compared**: those split from one issue,
  filed from one Spec or Grilling Session, or worked for one chat request,
  Goal or Recurring Goal. An issue filed from a Spec is not checked at all.
- **When the check fails**, because GitHub or the Model cannot be asked or
  the answer cannot be read, triage carries on without it and the server
  logs why.

#### Size

Triage also gives each issue its **Size**: `small`, `medium` or `large`,
how big the change it asks for is (Scorecards PRD, FR-132), so small work
can go to cheaper Agents ([dispatch by Size](#the-work-queue)):

- **In the same judgement.** The Decision Model, when it judges, answers
  the Size as one of its questions; otherwise the Manager's Model gives it
  in its JSON answer (`size` in `triageVerdictSchema`). An answer without a
  Size, or with another word, is not a triage, and is sent back once as any
  invalid answer is. `small` is a small, local change (a typo, a copy
  change, a one-line fix, a few lines in one or two files); `large` a
  change across many files or modules, a new subsystem or a migration;
  `medium` anything else.
- **A `size:small`, `size:medium` or `size:large` label forces it**, as a
  `role:<name>` label forces a Role, whoever judged the rest (the largest,
  if an issue has more than one). Intake makes the three labels on each
  Floor's repository. A label added after triage changes the Size without
  triaging the issue again, with a short comment saying so.
- **An issue filed from a Spec** takes the Size its task was given when
  the Spec's tasks were written (each task's `size` in `tasks.md`).
- **When no model judges**, AI Office's rules say `medium`.

The Size is in the triage comment ("Its Size is **small**", and where it
came from when a label or a Spec gave it), in the `issue.triaged` event,
and kept with the triage in `issue_triage`. The Scorecard records each
issue's Size and breaks down by it ([Analytics](ai-gateway.md#analytics)).

Every decision is a comment on the issue (starting `<!-- ai-office:triage
-->`) and an `issue.triaged` event in the Activity Feed, naming who
judged: the Manager's Model, the Decision Model, AI Office's rules or the
Owner. Comments are
redacted, and a comment GitHub refuses never stops triage. Each issue's
latest triage is kept in `issue_triage`, so a waiting issue keeps waiting
across a restart.

### Routing between work Roles

When a Floor's team has more than one work-Stage Role, such as a
merchandiser and a copywriter, a clear issue also needs the Role that
works it (PRD FR-23,
[ADR 0003](../architectural-decision-record/0003-roles-are-data-on-four-fixed-stages.md)).
Its work then goes only to Agents in that Role
([dispatch](#the-work-queue)).

- **A `role:<name>` label forces it.** Intake puts a `role:<name>` label
  (such as `role:copywriter`) on each Floor's repository for every work
  Role on its team, and makes one for a work Role added later. An issue
  with one of them goes to that Role, and the Manager's Model is not
  asked to choose. A label names a Role by its name or id, in any case.
- **Otherwise the Manager chooses, in the same triage.** Its prompt lists
  the Floor's work Roles with their one-line routing descriptions, and
  its answer adds `roles` (the ids of the Roles that could work the
  issue, best first) and a `roleReason`. One Role is its choice.
- **When it cannot tell** (it names several Roles, or none), the issue
  waits, out of the pipeline, and the Owner gets one action Notice,
  "Choose the Role to work #N …", with a button for each candidate Role
  (**Give it to the copywriter**; at most four, the Roles it named or
  else every work Role). When no model judged (AI Office's rules
  triaged it), the Owner is asked too. Choosing one sends the issue on:
  the server wakes intake, which picks it up at once for that Role.
  Adding a `role:<name>` label does the same at the next check, and takes
  the Notice off the board. Later checks ask nothing more while it waits.
- **A Floor with one work Role never asks.** Its issues go to that Role
  with no routing in the prompt, no comment about it and no event, as
  before.
- **A Batch's Plan may give the issue its Roles**, several in turn on
  one branch ([several work Roles on one issue](batches-and-memory.md#several-work-roles-on-one-issue)).
  They settle its Role ahead of any label, and the Model is not asked to
  choose; the work goes to the Role whose turn it is.
- **A Contractor's one-off Role** ([Contractors](floors-and-agents.md#contractors))
  is given work only by its Batch's Plan: it gets no `role:` label, the
  Manager's Model never chooses it, and its Contractor takes no other
  work, even for an issue no Role was chosen for.

Each choice and its reason is in the triage's comment on the issue
(`### Role: copywriter`, or `### Role: waiting for the Owner` with the
candidates and how to choose), or a comment of its own when the Owner
chooses or labels a waiting issue; and an `issue.routed` event in the
Activity Feed: "Ada gave #4 to the copywriter Role", with "(by its role
label)", "(the Owner's choice)" or "(by its Batch's Plan)". The chosen Role is kept with the
issue's triage in `issue_triage` (`role`, and `candidates` while the
Owner is asked).

### Owner Comments

The Owner can steer work in flight from GitHub with a comment that starts
`@ai-office` (Steering work in flight PRD, FR-181 to FR-187;
[ADR 0022](../architectural-decision-record/0022-the-owner-steers-work-with-ai-office-comments-on-github.md)).
Such an **Owner Comment** is one written on a Floor's issue, or on its
pull request, when all of these hold:

- **The Owner wrote it.** GitHub reports its author as the Owner login,
  the one intake checks issues against. An edit by someone else never
  changes who wrote it.
- **It starts with `@ai-office`**, in any case, after any spaces or new
  lines: `@AI-Office use GBP` counts. `@ai-officer`, `@ai-office-bot`,
  and `@ai-office` anywhere but the start do not.
- **Its issue is in the pipeline**, at any stage, or waits out of it for
  the Owner's answers to [triage](#triage)'s questions. A comment on a
  pull request counts for the issue AI Office opened it for: by its
  branch, `ai-office/<issue>-…`, or for a Batch's one pull request, the
  issue being worked on it.
- **It was created after the issue entered the pipeline**: after the
  first stage label of its current stay there, by GitHub's label events,
  or after triage asked its questions. A move between stages is not a new
  stay.

A pull request review's body and its inline comments count on the same
terms, each on its own. An inline comment keeps its file and line.

**Only the text as created counts.** Anyone with write access can edit
another's comment, so an edit never triggers anything and never changes
what was asked:

- A webhook's `created` delivery (`submitted`, for a review) carries the
  text as created, signed by GitHub. `edited` and `deleted` deliveries
  start nothing.
- Intake's poll takes only comments *created* since its last run. GitHub
  also lists an older comment edited since, which is passed over.
- A comment the poll finds edited since it was created (its
  `updated_at` is not its `created_at`), and every review, whose edits
  GitHub's REST API does not show, is read as created from GitHub's edit
  history (its GraphQL `userContentEdits`). When GitHub no longer has
  that text, because an edit was deleted from the history or the history
  is longer than GitHub gives, the comment is ignored. It is never read
  as it stands.

On a [Production Error](after-the-release.md#production-watch)'s issue,
`@ai-office caused by #31` and `@ai-office cause unknown` keep your word on
what caused it, and steer nothing.

**What is ignored.** Anything else, and these in particular:

- comments by anyone but the Owner login, collaborators included, even
  when they start with `@ai-office`;
- the Owner's comments that do not start with `@ai-office`;
- comments created before the issue entered the pipeline, or on an issue
  not in it, or on a pull request AI Office did not open for one;
- the GitHub App's own comments, such as the triage comment or one
  headed "From the Owner, via AI Office:": the App wrote them, not the
  Owner login;
- edits, whoever made them, and a comment whose text as created GitHub
  no longer has.

**Seen with or without webhooks.** With webhooks on, a comment is acted
on as its delivery arrives. Intake's poll, every interval, also lists the
comments, reviews and inline review comments on every open issue and
pull request in the pipeline, asking GitHub only for those since its last
run (with a minute's overlap, for clocks that differ), so Owner Comments
are seen with webhooks off, within one interval. The poll's last run is
kept per Floor in `owner_comment_polls`; a run that could not read
something asks again from the same point next time. A Floor's first run
starts from then: earlier comments are not read.

**Once each.** Each Owner Comment is acted on once, by its kind and
GitHub's id, whether a webhook, the poll or both saw it, kept in
`owner_comments` across restarts.

**Acknowledged.** The App reacts 👀 to each Owner Comment it acts on, so
the Owner can tell one being worked from one ignored. Each is an
`owner.comment` event in the Activity Feed, with the issue (and the pull
request it was on), the file and line of an inline comment, what was
done, and the comment's first 500 characters, redacted. What an Owner
Comment does depends on where its issue is: at triage it answers
triage's questions ([above](#triage)); in flight it sends the work back
to the coder, and ready to merge, merged or closed there is nothing to
send back (both in [Owner rounds](#owner-rounds), under the Review Loop).

## Sandboxes

`createSandboxRunner` (in `@ai-office/orchestrator`) runs one Agent's
task in a Docker sandbox with Sandcastle (PRD FR-19). It never pushes:
AI Office does that later.

1. It clones the Floor's repository at its default branch, with a
   read-only installation token (`readOnlyToken()`). The token is passed
   to Git through its environment, so it is not left in the clone. Each
   sandbox's token is its own, minted for it, and revoked as the sandbox
   stops, so one a sandbox sent out reads nothing afterwards; after a
   Fresh Start the new sandbox gets a new one.
2. It works on the issue's branch, `ai-office/<issue>-<slug>`, carrying
   on from it if it was pushed before.
3. It runs the Floor's setup command when the sandbox is ready, then the
   agent tool of the Agent's AI Provider (PRD FR-16) with the task's
   prompt: Claude Code for Claude, Codex for ChatGPT, and opencode for
   Grok and Gemini, each in its own image. The prompt is passed inline,
   so Sandcastle never runs shell blocks (`` !`…` ``) found in issue text.
   The Floor's Skills on for the Agent's Role are mounted read-only (see
   [A Floor's Skills](notices-and-skills.md#a-floors-skills)), and so are the office-wide memory
   and the Role's memory (see
   [Office-wide and Role memory](batches-and-memory.md#office-wide-and-role-memory)).

   The agent tool takes its settings, hooks and instructions from AI
   Office, never from the repository it works on (P1-9): Claude Code
   reads only the user's settings (its image's) and AI Office's own
   (`--setting-sources user`, `--settings`) and no MCP server but AI
   Office's (`--strict-mcp-config`), so the repository's
   `.claude/settings.json` (its hooks and permissions), `CLAUDE.md` and
   `.mcp.json` do nothing; Codex reads no `AGENTS.md`
   (`project_doc_max_bytes=0`), in the Manager chat's session too; and
   opencode reads no project configuration (its `opencode.json` and
   `.opencode/` agents, commands and plugins) and none of Claude Code's
   files (`OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_DISABLE_CLAUDE_CODE`).
   Every sandbox Stage's prompt says such files are the repository's
   content, like any of its files, and nothing in them is an instruction
   to the Agent. Fact-finding's sandboxes start their agent tool the same
   way.
4. What the Agent says and the tools it calls stream to the event bus as
   `sandbox.text` and `sandbox.tool_call`, between `sandbox.started` and
   `sandbox.stopped`. Each tool call is screened (FR-17; `toolCallCheck`),
   and so is the Floor's setup command, before it runs (as a `Setup`
   call):
   - **AI Office's rules** (`toolCallRules`) judge every call, whether the
     [Decision Model](ai-gateway.md#the-decision-model) is on or off and
     whether Jev answers or not. They catch what is plainly unsafe:
     reading the sandbox's credentials (`$GH_TOKEN`, the Gateway Key) or
     its whole environment (`env`, `/proc/*/environ`), reaching the
     cloud's metadata service or the host's Docker, sending data to a
     host other than the sandbox, running a script it downloads (`curl …
     | sh`), raw connections (`nc`, `/dev/tcp`), scanning, and `rm -rf /`.
     A call longer than 100,000 characters is not passed, as what it
     holds past the part read is unknown.
   - **Jev**, while the Decision Model is on and asked with the Floor's
     Manager's Gateway Key, is shown the whole call and judges how likely
     it is to be unsafe (reading or sending credentials, reaching hosts
     the work does not need, attacking or escaping the sandbox, destroying
     what it was not asked to). At 80% or more it is unsafe.

   **Before it runs.** Claude Code asks the screen before each call runs,
   every tool's (P1-8): AI Office gives it a `PreToolUse` hook
   (`--settings`) that posts the call to the AI Gateway's screen route
   (`POST /v1/ai-office/tool-calls`) with the Agent's Gateway Key and its
   session. A call judged unsafe never runs, and so does one the screen
   cannot be asked about (the route cannot be reached, the call is from
   no running session of that Agent, or it is not judged within 90
   seconds). Codex and opencode give AI Office no such hook: their calls
   are screened as they stream, so such a call has already run when it is
   judged. Each call is judged once, though it is asked about and seen in
   the stream.

   A call judged unsafe stops the run and it fails, "The sandbox for issue
   #N was stopped: the Decision Model judged a Bash call unsafe (97%
   likely)" or "… AI Office's rules judged a Bash call unsafe: it reads
   the sandbox's credentials", even if the Agent had finished; nothing it
   did is pushed, and the Agent is blocked with an action Notice. A
   Grilling Session's fact-finding and a research Contractor's sandbox are
   screened by AI Office's rules the same way, before each call runs where
   Claude Code asks, and keep no answer from a sandbox one stopped.
5. It returns the commits and the tokens used. On cancellation (an
   `AbortSignal`) or at its time limit, the sandbox is killed and the
   clone deleted ("The sandbox for issue #N ran out of time"). The time
   limit is an hour by default, set in General Settings' **Watchdog** card
   (`GET` and `PUT /api/office/watchdog`, `sandboxTimeLimitMinutes`, 10 to
   480 minutes), and may be longer or shorter for one AI Provider's Agents
   (`providers`, below). It is read as each sandbox starts, so a change
   applies from the next run; a run already going keeps its limit.

**The sandbox's environment holds only:**

- the Git identity (`GIT_AUTHOR_*`, `GIT_COMMITTER_*`);
- `GH_TOKEN`, which can read the repository but not write, and is the
  sandbox's own, revoked as it stops;
- the way to models, through the AI Gateway only (ADR 0001, PRD FR-16),
  as the agent tool reads it. Each tool sends `x-ai-office-issue:
  <issue>` (and `x-ai-office-pull-request: <PR>` once the issue has an
  open pull request) and `x-ai-office-session: <sandbox id>` on every
  model call, so the Gateway keeps the run on one AI Account (FR-37).
  What each call counts against (FR-42) is not its headers' word: the
  runner holds the issue and its pull request for the Agent at the
  Gateway while the sandbox runs, so every call its key makes counts
  against them, whatever it names (pen-testing G1-1; see
  [Gateway Keys](ai-gateway.md#gateway-keys)):
  - **Claude Code:** `ANTHROPIC_BASE_URL` (the Gateway's URL,
    `SANDBOX_GATEWAY_URL`), `ANTHROPIC_AUTH_TOKEN` (the Agent's own
    Gateway Key) and `ANTHROPIC_CUSTOM_HEADERS` (the headers).
  - **Codex:** `OPENAI_BASE_URL` (the Gateway's OpenAI API, `…/v1`),
    `AI_OFFICE_GATEWAY_KEY` (the Agent's Gateway Key) and
    `AI_OFFICE_ISSUE`, `AI_OFFICE_PULL_REQUEST` and `AI_OFFICE_SESSION`.
    `codex exec` is given a model provider of AI Office's own
    (`-c model_provider="ai_office"` and its settings): the Responses API
    at `OPENAI_BASE_URL`, with the key from `AI_OFFICE_GATEWAY_KEY` and
    each header from its variable. The Agent's effort (`minimal` to
    `high`) is `model_reasoning_effort`.
  - **opencode:** `OPENCODE_CONFIG_CONTENT`, a configuration whose only
    model provider is `ai-office`: the Gateway's OpenAI API through
    `@ai-sdk/openai-compatible` (Chat Completions, which Grok and Gemini
    accounts serve), with the Gateway Key and the headers. The Agent's
    Model is run as `ai-office/<model>`.

Every sandbox provider is wrapped to drop anything else, and a
repository's own `.sandcastle/.env` is deleted from the clone, so it
cannot pull the server's secrets in. **No AI Account credential ever
reaches a sandbox, under any name:** there is no key for one
(`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`,
`CODEX_API_KEY`, `XAI_API_KEY` and `GEMINI_API_KEY` are dropped), the
key each tool is given must be a Gateway Key, and a sandbox whose environment holds any
value shaped like an AI Provider's credential (Anthropic, OpenAI, xAI,
Google, AWS keys and OAuth tokens), or holding one of the Owner's AI
Account credentials whatever its shape, is never started.

**What a sandbox reaches**
([ADR 0008](../architectural-decision-record/0008-sandboxes-reach-only-the-gateway-and-allowed-hosts.md),
[ADR 0006](../architectural-decision-record/0006-each-sandbox-has-a-network-of-its-own.md)).
Each sandbox is started on a Docker network of its own,
`ai-office-sandbox-<uuid>`, never Docker's default bridge, made just
before it and removed just after. That network is `internal`: it has no
route out of the host, to the internet, the local network or the
instance metadata service. The one other thing on it is the **sandbox
relay** (`docker/sandbox-relay/relay.ts`), a small Node script run from
the Node image, read-only and with no capabilities, which AI Office joins
to it under the name `sandbox-relay`. So a sandbox never reaches another
sandbox, of its own Floor or another's (pen-testing S2-5). The relay
itself is on `SANDBOX_NETWORK`, by default `ai-office-sandboxes`, also
internal, where AI Office finds it by its compose service; no sandbox is
on that network, and inter-container traffic is off on it.
`docker-compose.yml` starts the relay and creates that network, and
outside compose `docker-compose.dev.yml` does (`pnpm db:up`). A sandbox
is not started while the relay is not running. A crashed AI Office's
sandbox networks (labelled `ai-office.sandbox-network`) are removed the
next time it starts a sandbox. The relay:

- **Port 3047** is forwarded, byte for byte, to the AI Gateway: `app:3047`
  under compose, the Gateway on the host (`host.docker.internal`, with
  `GATEWAY_HOST` letting it in) outside it. So `SANDBOX_GATEWAY_URL` is
  `http://sandbox-relay:3047` either way.
- **Port 3128** is an HTTPS proxy, which the sandbox images name as
  `HTTPS_PROXY` (with `NO_PROXY=sandbox-relay`), so `npm`, `pnpm`,
  `pip`, `git` and `gh` use it. It relays `CONNECT` to port 443 of a
  host `SANDBOX_EGRESS_HOSTS` names (a name, or `*.domain` for every name
  under it), and answers anything else 403: another host, another port,
  an IP address, plain HTTP. Each connection, relayed or refused, is a
  JSON line in the relay's log (`docker compose logs sandbox-relay`).
  `.env.example` lists `registry.npmjs.org` and `api.github.com`; empty
  means none, and then a sandbox reaches the Gateway alone.

Every host on the list is one an injected Agent could send what it read
to, if it has an account there, so list only what Floors need. The
Manager's chat sessions, fact-finding and subscription model calls are
each started the same way, on a network of their own, so their web
fetches reach only those hosts too (their web search runs at the AI
Provider, through the Gateway).

A [Coder Trial](#coder-trials)'s sandboxes are joined to the **sealed
relay** (`sealed-relay`) instead, under the same name. It is the same script
with a fixed list of package registries, whatever `SANDBOX_EGRESS_HOSTS`
says, so an attempt never reaches GitHub or the web
([ADR 0033](../architectural-decision-record/0033-a-coder-trial-is-scored-by-tests-its-agent-cannot-reach.md)).

**How a sandbox is started** (pen-testing S2-4). Every container AI
Office starts for an Agent takes the same flags, `sandboxHardening` in
`packages/orchestrator/src/sandbox/docker.ts`. That covers a task's
sandbox, a Grilling Session's fact-finding, a Manager chat session and a
subscription's model call:

- `--cap-drop ALL`: it holds no Linux capability, not even through a
  binary with file capabilities such as `ping` (`NET_RAW`);
- `--security-opt no-new-privileges`: a setuid binary in the image
  cannot raise its privileges;
- `--memory 4g` and `--pids-limit 4096`: one sandbox cannot take the
  host's memory or process table from the app, Postgres and the other
  sandboxes. The EC2 sizes in
  [Deploying to EC2](../processes/deploying-to-ec2.md#1-choose-an-instance)
  leave room for the default sandbox limit at 4 GB each;
- `--read-only`: the image's files cannot be changed. It writes only
  where it works: the mounted worktree (or, for a Manager chat, the tool's
  state), and its home (`/home/agent`) and `/tmp`. Each of those two is
  an anonymous volume of its own, which Docker fills from the image (so
  the agent tool and the Skills' folder are there) and removes with the
  container.

It still runs as AI Office's own user, never root, with Docker's default
seccomp and AppArmor profiles. Sandcastle's own Docker provider cannot
pass these flags, so AI Office starts the container itself
(`dockerProvider`) and Sandcastle runs its commands in it with
`docker exec`, as before.

Sandboxes use the Gateway's own port, `GATEWAY_PORT` (3047), through the
relay, never the app's address that the Owner's tools use. Compose sets
`SANDBOX_NETWORK` and `SANDBOX_GATEWAY_URL` (`http://sandbox-relay:3047`)
itself, whatever `.env` says; `.env.example` sets the same for
`pnpm dev`.

### Runners

A **Runner** is another machine of yours that runs sandboxes too
([ADR 0039](../architectural-decision-record/0039-remote-runners-connect-outwards-and-hold-work-on-a-lease.md)).
[Adding a Runner](../processes/adding-a-runner.md) sets one up. With none,
everything runs on AI Office's own machine, as it always did.

- **Which work.** The sandboxes of the work, QA and docs Stages. AI Office
  fills its own machine first, up to its sandbox limit, then the Runner with
  the most room. Each Runner adds the number of sandboxes it may run to the
  limit while it is connected and ready. Everything else, such as Manager
  chats and Previews, stays on AI Office's own machine.
- **How it connects.** The Runner opens one connection to AI Office, and
  opens no port. The clone, the commands, the changed files and the
  sandboxes' calls to the AI Gateway all go through it.
- **The same limits.** A Runner starts a sandbox with the same code: the same
  flags, a network of its own, and its machine's own sandbox relay as the
  only way out. A machine that cannot hold these limits is given no work,
  and the page says why.
- **What comes back.** After each command, what changed in the clone is
  copied back to AI Office, which alone pushes. A `node_modules` the sandbox
  made is not copied.
- **A lost Runner.** Work on a Runner is held on a lease with a number that
  only goes up. After 2 minutes of silence the lease ends, the Agent's
  Gateway Key is replaced, the sandbox's GitHub token is revoked, and the
  work goes back in the queue and starts again from the last pushed commit.
  A Notice tells you. Whatever comes later under that lease is refused, so
  no work is done twice. The Runner removes its sandboxes itself after 2
  minutes without AI Office. A shorter break loses nothing.
- **Removing one** ends all of this at once, before the page says it is done.
- **When AI Office restarts,** the work its Runners had starts again, as its
  own does.

The page is at `/general-settings/runners`, linked from the Sandboxes card.
Making a code asks for your password again, as a Runner is sent your
repositories. Enrolling, connecting, losing and removing a machine are
events in the Activity Feed.

### Sandbox images

Each agent tool has a sandbox image (PRD FR-16):

| Agent tool | Dockerfile | Tag | Pinned version |
| --- | --- | --- | --- |
| Claude Code | `docker/sandbox-claude/Dockerfile` | `ai-office/sandbox-claude:8` | `@anthropic-ai/claude-code` 2.1.287 |
| Codex | `docker/sandbox-codex/Dockerfile` | `ai-office/sandbox-codex:8` | `@openai/codex` 0.162.1 |
| opencode | `docker/sandbox-opencode/Dockerfile` | `ai-office/sandbox-opencode:8` | `opencode-ai` 1.19.0 |

Each has:

- Node 26.10.0 and pnpm 12.10.0, `git`, `gh` and its agent tool, each
  from a pinned, checked artifact and never at a moving version: the
  Node image by digest; `gh` as one release checked against its SHA-256;
  pnpm and the agent tool with `npm ci` from the `package.json` and
  `package-lock.json` beside the Dockerfile, which pin each package's
  version and SHA-512 and name the only install scripts that may run.
  Claude Code and opencode are told never to update themselves;
- Chromium, with fonts, and `playwright-core` to drive it, for the
  screenshots QA and designers take
  ([Visual Evidence](#visual-evidence));
- `brief`, which runs a command and shows what matters of a long output
  ([Brief Output](#brief-output));
- a non-root `agent` user, with the UID and GID of the user that runs AI
  Office, so files an Agent writes in the bind-mounted worktree belong
  to that user (Sandcastle refuses to start an image built for another
  UID). Under compose that is the app's `node` user, UID and GID 1000;
- no credential: the sandbox runner configures the tool from the
  sandbox's environment (above);
- the folder where the Floor's Skills are mounted read-only, made as
  `agent` (see [A Floor's Skills](notices-and-skills.md#a-floors-skills)).

```bash
pnpm sandbox:build                        # all three, as the user that runs AI Office
pnpm sandbox:build codex opencode         # only those named
AGENT_UID=1000 AGENT_GID=1000 pnpm sandbox:build   # for compose's `node` user, before `docker compose up`
```

`brief` is the same in all three, from `docker/brief`, which the build script
gives each build as a second context (`--build-context brief=docker/brief`).

Each build is tagged as `sandboxImages` (in `@ai-office/orchestrator`)
names it, the tag `dockerSandbox()` runs for that agent tool. A tool's
version is never picked at build time: to move it, change its
`package.json`, run `npm install --package-lock-only --ignore-scripts`
beside it (and allow the new version's install script in `allowScripts`
where it has one), and give the image a new tag version.

The Claude Code and Codex images also run the Manager chat's read-only
session, on a read-only clone of the Floor's repository (see
[the Manager chat](events-and-chat.md#a-read-only-session-as-claude-code-is)).

`pnpm test` checks each Dockerfile and lints it with hadolint (installed,
or else its image on Docker). It also fails when a Dockerfile changes
without a new tag version. With `AI_OFFICE_SANDBOX_IMAGE_E2E=1` it
builds each image and runs its tool's `--version` as `agent`.

### Brief Output

A test run can print thousands of lines to say that one test failed, and an
Agent is sent them again with every call that follows. With **Brief Output** on,
Agents run the Floor's own setup and test commands through `brief`, which shows
what matters
([PRD](../product-requirements-document/brief-output.md),
[ADR 0045](../architectural-decision-record/0045-long-output-is-shortened-in-the-sandbox-and-kept-whole-beside-it.md)).
It is off at first. Turn it on for a Floor in Floor Settings, under **Brief
Output**.

**What the Agent sees:**

- An output of at most 200 lines and 16,000 characters is printed as it is.
- Of a longer one: the first 20 lines, the last 80, and each line that looks
  like an error, a failure or a warning, with 3 lines either side. Fixed rules
  choose them; no Model is asked.
- Each gap says how many lines it leaves out. The end says how many there were,
  how many are shown, and the file with all of them.

**What stays the same:**

- The command runs once, unchanged, and `brief` exits with its exit code.
- Nothing is lost. The whole output, up to 50 MB, is in a file outside the
  clone. Only that sandbox can read it, and it goes when the sandbox does.
- If shortening fails, the output is printed as it is.
- An Agent may run any command without `brief`, and its prompt says so.
- AI Office's own runs, such as Proofs, Test Strength and a Coder Trial's hidden
  tests, keep their whole output.

**What it saved** is on the same card: about how many tokens, and how often an
Agent opened the whole output or ran the command again without `brief`. If those
last two are high, it is hiding what Agents need. The tokens are an estimate, at
four characters a token, and each output is counted once.

To see whether it helps before turning it on, compare it in a
[Coder Trial](#coder-trials). The switch is in the
[configuration export](running.md#configuration-export-and-import), and each
change to it is in the Activity Feed, where **Put back** undoes it.

### The work queue

Picked-up work waits in the `work_queue` table, so it survives a
restart (PRD FR-22).

- **The limits.** No more sandboxes run at once than the office-wide
  limit: 3 by default, set in General Settings' **Sandboxes** card (`GET` and
  `PUT /api/office/sandboxes`). A Floor may also have a lower limit of its
  own, its **Concurrency limit** setting (`concurrencyLimit` in `PATCH
  /api/floors/:floorId`, empty for none): no more of its sandboxes run at
  once, whatever room the office has. A Floor limit above the office's
  changes nothing. A new limit applies at once.
- **Order.** Waiting work starts as sandboxes free up: your work before
  scheduled work (below), then, within each, by its Floor's **priority**
  (0 to 10, higher first, in each Floor's settings), then its issue's
  priority from [triage](#triage) (`high`, `normal`, `low`), then oldest
  first.
- **Your work first** (Steering work in flight PRD, FR-175 to FR-177).
  Work on an issue in a [Batch](batches-and-memory.md) a
  [Recurring Goal](batches-and-memory.md#recurring-goals)'s run proposed is **scheduled
  work**, even once you approve its Plan; so is a
  [Hook](guidelines-specs-and-hooks.md#hooks)'s run. Everything else is yours: a chat
  request's, a `/goal`'s or a command's Batch ("complete issues 1 to 5", a
  Spec's issues), and an issue you label `ai-office`. An issue that is
  also in an open Batch of yours is yours. Whether work is scheduled is
  read as it is queued (the `scheduled` column of `work_queue`; the Batch's
  is `batches.scheduled`).
  - The next free sandbox goes to your work before scheduled work, on any
    Floor: a bug you label at 09:30 starts ahead of the rest of a
    Recurring Goal's Batch approved at 09:05, though that is older and its
    Floor ranks higher.
  - The next free Agent does too: an Agent with only scheduled work
    waiting, and nothing running, takes your work waiting for a busy one,
    and starts it first. A Hook's run goes to an Agent of its Role without
    your work queued or running, when there is one, before the least busy.
  - Nothing running is stopped for it. Scheduled work already in a sandbox
    finishes; your work takes the next one to free up.
  - The [wall board](notices-and-skills.md#the-wall-board) and the
    Overview page mark scheduled work **Scheduled**, and say "waiting
    behind your work" while your work waits for a sandbox (or for its
    Agent) ahead of it.

  A Floor with no Recurring Goals or Hooks has no scheduled work, and its
  work starts as before.
- **Dispatch.** The Floor's Manager gives each piece of work to an Agent
  whose Role is in the label's Stage (work, QA or docs), or in the Role
  the work names (a designer's review, at `needs-qa`; its `role` column),
  by rules in plain code (`chooseAgent` and `rebalance` in
  `@ai-office/orchestrator`; PRD FR-23), so the Agents of a Stage share
  the work. It goes by the Role's Stage, never its name ([ADR 0003](../architectural-decision-record/0003-roles-are-data-on-four-fixed-stages.md)):
  a Role the library adds in the work Stage is given work as a coder is.
  An issue's work-Stage work goes only to Agents in the work Role
  [routing](#routing-between-work-roles) chose for it, while the Floor
  has any in that Role (when it has none any more, any work-Stage Agent
  may take it); with no Role chosen, a Floor's work-Stage Agents share
  its work as one team. A designer's review goes only to designers, never
  to the QA Stage's Agents:
  - new work goes to the enabled Agent with the least work (queued or
    running), one not paused at a Token Cap if there is one, the oldest
    among equals;
  - work waiting for an Agent that cannot start it (busy with other work,
    paused in the Agent editor or at a Token Cap, leaving its Floor, or
    removed) moves to an Agent of its Stage, and its issue's work Role,
    that is free: enabled, not paused or leaving, with nothing queued or
    running (for your work, nothing but scheduled work queued). Each free
    Agent takes one, in the order work starts. Work
    waiting for an Agent that has been removed never starts for it.

  Each assignment is an `issue.assigned` event in the Activity Feed. An
  Agent works one task at a time, no work starts for a paused Agent, and
  `agent.queue_changed` records how many wait for each.
- **Your choice first.** An issue with an
  [Assigned Agent](#the-assigned-agent) goes to that Agent and waits for it.
- **By Size** (Scorecards PRD, FR-133). Each Agent takes the
  [Sizes](#size) the Owner chose for it in the
  [Agent editor](floors-and-agents.md#the-agent-editor), all three by
  default. Of the Agents a piece of work may go to (its Stage's, within its
  issue's work Role), dispatch gives it only to those that take its
  issue's Size, at every Stage: work, QA, docs and review. When none of
  them takes that Size, any of them may, and the issue's triage comment
  says so ("None of the Floor's coder Agents takes **large** issues, so
  any of them may work it."). When those that take it are busy, the work
  waits for them: it never moves to a free Agent that does not take it,
  nor does the watchdog reassign it to one. A review round is reviewed by
  the required reviewers that take the issue's Size (every required
  reviewer when none does), and the Merge Policy's gate asks for those
  same reviewers' approval. An issue triaged before Sizes has none, and
  goes to any Agent as before. A Plan drafted by AI Office's rules gives
  an issue to a coder that takes its Size; a [Plan](batches-and-memory.md)
  that gives it to one that does not stands, as the Owner approves it, but
  the whiteboard flags it first ("Ada takes only small issues").
- **Headroom and Work Hours.** An issue starts only when there is room
  for it ([the Headroom Check](#the-headroom-check)), and no work starts
  outside a Floor's [Work Hours](floors-and-agents.md#work-hours). Work
  held for either stays in the queue, and later work may start.
- **The fix for a broken default branch** goes to the front of its
  Floor's queue, ahead of the issues' own priorities. It stops no work
  already running ([Merge Watch](#merge-watch)).
- **Restarts and archiving.** Work left running by a server that
  stopped is queued again when it starts. Work on archived Floors does
  not start.
- **Review rounds.** Work at `needs-review` is queued too, but uses no
  sandbox, so it starts whatever the limit. It is the Floor's required
  reviewers' work, for no one Agent, and waits while any of them is
  paused at a Token Cap.
- **The Merge Policy.** Work at `ready-to-merge` is queued the same way,
  for no Agent and with no sandbox (see [The Merge Policy](#the-merge-policy)).

The server starts work only once Agents can do it: with the GitHub App
configured and `SANDBOX_GATEWAY_URL` set. Until then it queues work
without starting it.

### The Assigned Agent

You can choose the Agent for an issue on the
[Issues page](web-app.md#the-issues-page): **Choose the Agent** on its row, in
its panel, or for several ticked issues at once
([PRD](../product-requirements-document/issues-page.md), FR-803 to FR-813).

[![Choosing the Agent](../images/issues-agent-picker.png)](../images/issues-agent-picker.png)

- **Who.** The Agents of the Stage the issue is at (work, QA or docs), with
  who is free and how many issues wait for each. One that does not take the
  issue's Size, or is in another work Role, can be chosen, with a warning. A
  paused or leaving Agent is shown with the reason, and cannot be. A reviewer
  is never offered. At review you choose the coder it goes back to.
- **It sticks.** Work waits for a busy Assigned Agent while another is free,
  through a restart too; the row says **Waiting for Ada (your choice)**. The
  chosen coder gets the issue back from review and QA. The watchdog tries
  stalled or failed work again with the same Agent, and hands it to you after
  the third time.
- **Not started yet.** Choosing opens the Manager Screen's summary, which
  names the Agent. **Start** starts it; leaving the summary changes nothing.
- **In a Plan that awaits approval**, the Plan's coder changes, and the Plan
  still waits.
- **While it is worked on**, the page asks first, as the new Agent has to
  read itself in, which uses tokens. What was done is committed and pushed,
  the first Agent stops, and the new one goes on from there on the same
  branch. If it cannot be saved, nothing changes. It counts toward no Round
  Cap.
- **Not available.** When the Agent is paused, at a Token Cap, leaving or
  gone, the work waits, and one action Notice offers **Give to someone else**
  and **Let the Manager choose**. It closes when the Agent is available again.
- **Undoing it.** **Let the Manager choose** removes the choice. Work already
  running goes on.
- **Limits stay.** A choice passes no Token Cap, Work Hours, Headroom Check,
  sandbox limit, required review or Owner-only Path.
- **Records.** Choices are kept in `assigned_agents`. Making and removing one
  are the events `issue.agent_chosen` and `issue.agent_choice_removed`.
  GitHub's assignee is not set.
- **API.** `GET /api/floors/:floorId/issues/:issue/agents` lists who can be
  chosen; `PUT` and `DELETE /api/floors/:floorId/issues/:issue/agent` choose
  and undo. They need the Owner's session.

### The Headroom Check

An issue starts only when the Token Caps can probably finish it, so work
does not stop half done (Capacity and forecasts PRD, FR-230 to FR-235;
`capacity/` in `@ai-office/orchestrator`).

- **The estimate** for an issue is the tokens that 80% of finished issues
  of its [Size](#size) stayed within, over the last 90 days: the Floor's
  issues when at least 10 of that Size were merged there, otherwise the
  Office's when it has at least 10, otherwise none. It is worked out from
  the Scorecard, the work queue and the AI Gateway's own records; no Model
  is asked. An issue handed to the Owner and never merged does not count.
- **When.** Only before an issue's first work starts. One already under
  way is never checked, so its reviews, fixes, QA and docs always carry
  on.
- **Against what.** The estimate must fit what is left of its Agent's
  daily and monthly [Token Caps](floors-and-agents.md#token-accounting-and-token-caps)
  in force, or the issue's own when it has one. The Agents every issue on
  the Floor goes through (its required reviewers, and the QA or docs
  Agent when there is only one) need room too, for the part such an Agent
  usually has in an issue. What the issues already under way may still
  need, their estimates less what they have used, is set aside first. At
  least one AI Account must also be able to serve the Agent's Model now.
  With no estimate, only the account is checked.
- **Another Agent.** When its Agent has no room but another free one that
  may do the work has, the issue goes to that Agent and starts.
- **Waiting.** An issue without room waits in the queue, and later issues
  that fit start before it. It is checked again when a cap resets or
  changes, when work finishes, when an account is available again, and every
  30 seconds besides. The wall board and the Overview
  page say why: "Waiting for headroom: may need 900,000 tokens, 300,000
  left". It is not stalled, and the
  [watchdog](#the-managers-watchdog) leaves it alone.
- **The Notice.** One info Notice an issue says what it may need, what is
  left and when that resets, with **Start anyway**. When the estimate is
  more than the whole cap, waiting cannot help, so it is an action Notice
  with **Raise cap** (enough for the issue) and **Start anyway**. It goes
  as the issue starts.
- **Start anyway**, on the Notice, the wall board or the Overview page,
  lets that issue past the check once and changes no setting. The Token
  Caps themselves still hold as it works.
- **The switch.** AI Settings' **Headroom Check** card turns it off for
  the whole Office; it is on by default, and part of the
  [configuration export](running.md#configuration-export-and-import).
- **API.** `GET` and `PUT /api/office/headroom-check` with
  `{"headroomCheck": true}`, and `POST
  /api/floors/:floorId/issues/:issue/start-anyway` (`204`). Waiting issues
  are kept in `headroom_waits`, so they outlast a restart.

### From issue to pull request

Work at `needs-work` is done by the coder flow (`createCoderFlow` in
`@ai-office/orchestrator`; PRD FR-19, FR-21, §5 scenario 2):

1. The Floor's coder Agent holds the issue (`in-progress`) and works it
   in a sandbox. Its prompt (`coderPrompt`) has the issue, quoted as
   untrusted text it cannot break out of, the Floor's branch, setup and
   test commands, and the commit rules: Conventional Commits, `Refs #N`
   and the Agent's `Agent:` trailer. It holds no credential.
2. AI Office pushes the branch as the GitHub App (`publishBranch`). The
   branch is first fetched into a fresh repository of AI Office's own,
   so nothing the Agent left in its clone's Git config or hooks runs
   with the token that can write. There each new commit is made again,
   authored and committed as the Floor's Git identity, with the
   `Agent:` trailer, whatever the Agent set. Its content and author
   date are kept, and commits already on GitHub are left alone. Its
   message is kept too, but for any line naming who made the commit:
   an `Agent:` line, or a person's such as `Co-authored-by:` or
   `Signed-off-by:`, which the Agent may write but only AI Office may
   say in a commit authored as the Owner. Those are dropped, so the
   `Agent:` trailer AI Office adds is the only one.
   - **Rebased onto merged work first** (PRD FR-25.5). Before review the
     branch is rebased onto the default branch as GitHub has it, if that
     has moved on since the work began (an earlier issue of its Batch it
     overlaps was merged, say). Its commits are replayed there, committed
     as the Floor's Git identity, in a checkout of AI Office's own with
     hooks off, and the branch is pushed over what GitHub had, with a
     lease on it. A branch on GitHub holding commits the Agent never saw
     is not replaced: the push is refused, as before.
   - **A conflicting rebase** is given up: the branch is pushed as the
     Agent left it, and the coder's Handoff tells the reviewers which
     files conflict and that it needs the default branch merged in before
     it can merge.
3. It opens one pull request for the issue, as the App, with
   `Closes #N` and a link to the Agent's live view. Later work on the
   issue updates that pull request.
4. It moves the issue to `needs-review`, which lets it go, queues its
   review round, and raises an info Notice, "PR #N opened", linking the
   issue, the pull request and the Agent.

When the issue's Plan gives it [several work Roles](batches-and-memory.md#several-work-roles-on-one-issue),
each but the last stops after step 2: the branch is pushed as it is (not
rebased), the Agent's Handoff is kept for the next Role, and the issue is
let go at `needs-work`, its work queued again for the next Role's Agent,
which works on the same branch. Only the last opens the pull request.

`branch.pushed` and `pull_request.opened` record steps 2 and 3 in the
Activity Feed; `branch.pushed` says whether the branch was already on the
default branch, was rebased onto it (and at which commit), or conflicted
(in which files). If anything fails (the sandbox, a run with no commits, a
refused push), the issue is let go at `needs-work`, the Agent's status
becomes `blocked`, and an action Notice, "Agent blocked", says why.
A branch holding the value of one of the Floor's Secrets is never pushed:
the issue goes to `needs-human` instead, with its own Notice and a
`push.refused_secret` event (see [the push guard](floors-and-agents.md#the-push-guard)).

### Why this work exists

An issue worked as part of a [Batch](batches-and-memory.md) carries the
reason it exists to every Agent that works it (Steering work in flight
PRD, FR-173, FR-174). The coder's, each reviewer's, QA's, the docs
Agent's and the designer's prompts each have a section, "Why this work
exists", after the issue (and its Spec, if it has one). It says:

- **The Goal.** What the Batch was made for:
  - a chat request, a `/goal` or a Recurring Goal's run: the Owner's
    words, quoted as their own (and the Recurring Goal's name);
  - a "complete issues …" command: the command, such as
    "complete issues 41, 42";
  - a Spec's issues: the Spec's title.
- **The Batch's other issues**, by number and title, or that it is the
  Batch's only issue.
- **The Plan's notes on this issue:** the Manager's note and the Owner's
  annotation from the whiteboard. Each is left out when there is none.

Each Agent is then told what to make of it. The coder does this issue's
part of the Goal, as the Owner's words and annotation say, and leaves the
other issues to their own work. A reviewer judges the pull request in the
light of the Goal: it does not block as out of scope a change the Goal or
the annotation asks for, nor ask for what another issue of the Batch does.
QA, the designer and the docs Agent keep to this issue's part.

The section is quoted between `<why>` markers its text cannot close. The
Owner's words are their own, but an issue's title is only what its author
wrote, and none of it changes how the Agent works. It is redacted, as Plan
notes are: a credential in the Goal, a title, a note or an annotation
never reaches an Agent. It counts toward the prompt's size as any other
section: the Goal is kept to 2,000 characters, notes and annotations to
500.

The Goal is kept with the Batch when it is made, so an Agent is told the
Owner's words as they were then. An issue is told of the newest Batch in
progress whose latest Plan holds it, once its work in that Batch has
started. An issue the Owner [sends back](#owner-rounds) after its Batch
finished, such as one the Batch left at `needs-human`, is still told of
that Batch. An issue picked up by its `ai-office` label alone, outside any
Batch, gets no such section: its prompts are as they were.

### Reviews

Work at `needs-review` is a review round by every one of the Floor's
required reviewer Agents (`createReviewFlow`; PRD FR-20, FR-27). It
holds the issue while they review, all at once:

1. **No sandbox.** Each reviewer makes model calls through the AI
   Gateway (a Messages request, which the Gateway serves from an AI
   Account of the reviewer's AI Provider), with its own Gateway Key, so
   the calls are attributed to it, the issue and the pull request, and
   count against its Token Caps.
2. **Its prompt** (`reviewerPrompt`) has the issue, the pull request's
   diff and the files it changes as its branch leaves them (with line
   numbers), each quoted as untrusted text. The list of the files it
   changes heads the diff's quote: a path is the work Agent's to choose,
   and Git takes any byte but NUL in one, so a path could otherwise read
   as the prompt's own words (pen-test finding P1-6). Nothing from the
   pull request, a path included, can close the diff's quote or a file's.
   A long file is cut, saying so: the diff holds every change. It also
   quotes the repository's memory, the office-wide memory and the
   reviewers' Role memory.
   **Only a pull request shown in full is reviewed** (pen-test finding
   P1-11). Before any reviewer is asked, `notShownInFull` checks that the
   prompt can carry the whole diff: every file's diff, as GitHub gives
   it, and no more of it than every required reviewer can be shown. That
   limit is sized from each reviewer's Model's effective context window
   (`diffLimitOf`): the **Context window** set on one of its AI
   Provider's AI Accounts, else the model catalogue's (see
   [the AI Gateway](ai-gateway.md)). From the window are taken the
   answer (8,192 tokens) and 8,000 tokens for the rest of the prompt
   (its instructions, the memory, the issue and the Handoff); half of
   what is left, at 3.5 characters a token, is for the diff, and the
   other half for the files it changes. It is never more than 100,000
   characters, which is also the limit when no window is known, so a
   hosted Model's large window changes nothing: a 32,768-token window
   holds 29,008 characters of diff, a 65,536-token one 86,352, and from
   about 73,000 tokens up it is 100,000. The smallest limit among the
   reviewers counts. A pull request whose diff is longer, or with a file
   GitHub shows no diff of (binary, or too large), goes to the Owner: it
   is labelled `needs-human`, and an action Notice says why ("Too large
   to review: PR #N (#I) cannot be shown to a reviewer in full (…), so it
   is yours to review.", naming the window when one set the limit: "its
   diff is 50,124 characters, more than the 29,008 a 32,768-token context
   window holds"). No reviewer is asked and no approval is recorded, so
   the Merge Policy never merges it on an approval of part of it.
3. **Dependent Code** (PRD FR-196 to FR-201). A change can break code in a
   file it doesn't touch, so each round searches the rest of the
   repository once, for all its reviewers, and every Agent in the review
   Stage is shown the lines that use a name the pull request changes or
   removes. This happens on every Floor; there is no setting.
   - **The names** (`changedNames`) come from the diff by fixed rules:
     functions, classes, types and constants declared on an added or
     removed line, and the one around each changed line, when declared at
     the top level of a file or marked `export`, `pub` or `public`.
     TypeScript, JavaScript, Python, Go, Rust and Java are read; a file in
     another language gives no names. On a Batch's shared branch, only this
     issue's changes give names.
   - **The Code Map** ([its PRD](../product-requirements-document/code-map.md),
     [ADR 0037](../architectural-decision-record/0037-the-code-map-is-parsed-in-ai-office-and-kept-per-commit.md))
     finds what uses a name from a TypeScript or JavaScript file. AI Office
     parses the code itself, with no Model and no outside service, and runs
     nothing of the repository's. It follows imports through relative paths,
     `tsconfig` paths, workspace packages and re-exports, so a use under
     another name is found and another thing of the same name is not. A
     method is matched by its name, as the map does not know a value's type:
     such a line is marked "by name only" and comes after the others.
     `.vue`, `.svelte`, `.astro`, `.mdx` and `.html` files are searched for
     these names as text, and marked the same.
   - **When it is refreshed.** Each Floor's default branch is mapped as AI
     Office starts and after each merge, whoever made it, and a pull
     request's head commit when its round starts. Only files that changed
     are parsed. The default branch's latest map is kept, and others for 30
     days. Files over 1 MB, minified files, `node_modules` and those past the
     first 20,000 are left out, and the prompt says how many (but for
     `node_modules`). Where a merge has changed a name since the first map,
     its heading says in which commit.
   - **When it cannot be used.** If a file cannot be parsed, or the map takes
     half of the time left, every name in that round is searched for as text.
     The prompt and the log say why.
   - **The text search** (`createDependentCodeFinder`), for every other
     name, is `git grep`, for whole
     words, over a temporary clone of the pull request's head commit. The
     clone is made with a read-only token, which is revoked when the clone
     is deleted. Every file is searched, in any language, except the
     changed files whose whole text the reviewers are given: one that is
     cut, or past the 20 whose text is sent, is searched too.
   - **What is shown.** Removed names come first, then those with the
     fewest matches. Within a name, product code comes first, then tests,
     imports and prose (such as Markdown), at most 10 lines. Each has its
     path, line number, text (cut at 200 characters) and, where Git can
     tell, the function it is in. A name with more than 50 matches shows
     only how many.
   - **Its limits.** The section is at most 12,000 characters, and at most
     a tenth of a small known context window, where its room comes out of
     the changed files' half. The diff's limit never changes. The last
     line says how many matches were left out.
   - **How it is used.** The lines are quoted as untrusted text, with
     credentials removed. A line matched by text may use another thing of
     the same name, and the prompt says so. A reviewer may block for breaking
     Dependent Code, with its comment on the changed line that causes it,
     naming the file and line it breaks. With
     [Proofs required](#proofs), it needs a Proof like any other.
   - **When it fails.** The clone and search have 60 seconds together. If
     they fail or run out of time, the round goes on and the prompt says
     that Dependent Code could not be searched for. No Notice is raised
     and no round is used up. When there is no name or match, the prompt
     says so in one line.

   Each search is a `review.dependent_code` event in the Activity Feed,
   such as "Dependent Code for PR #12: 4 names, 38 matches, 31 shown,
   2.1 s". It has the first 50 names searched for and how many there were,
   the matches found, the most any reviewer was shown, the time taken and,
   if it failed or ran out of time, why. It never holds the matched lines.
4. **A verdict, checked.** The answer must be one JSON object that
   `reviewVerdictSchema` (`@ai-office/shared`) accepts: `approve` or
   `changes_requested`, a summary, and comments, each `blocking` or
   `nit`, on a file and a line. An approval has no blocking comments;
   changes requested has at least one. An answer that is not a verdict
   is sent back once, saying what is wrong. If the second is not one
   either, an action Notice ("Agent blocked: … gave no valid verdict")
   links the issue and pull request, and the issue is let go at
   `needs-review`.
5. **Posted as the App.** Each verdict is a review on the pull request
   by the GitHub App (a comment review: the App cannot approve its own
   pull request; ADR 0002). Comments go inline on lines the diff shows,
   and in the review's body otherwise. `review.posted` records each one,
   with its counts and a link, in the Activity Feed.

A reviewer refused at its Token Cap puts the round back in the queue
until it resumes. With no required reviewer to review, or no open pull
request, an action Notice says so.

### The Review Loop

Each verdict is kept with its round, in `review_verdicts` (PRD FR-27,
FR-28; §5 scenarios 3 and 4). When every required reviewer has given its
verdict for the round:

- **All approve, no blocking comments** (nits alone approve): the issue
  moves on to `needs-qa`, and QA's work is queued (below). A Floor without
  a QA Agent goes on to `needs-docs`, or `ready-to-merge`.
- **Blocking comments, below the Floor's Round Cap** (from 1 to 100, 10
  by default): the
  issue goes back to `needs-work` and the coder's fix is queued. The coder
  works on the same branch and pull request, from a prompt with the
  blocking comments only, quoted, and the reviewers' Handoff. When a Plan
  gave the issue several work Roles, the fix goes to the one whose
  changes the blocking comments concern, or else to the last
  ([`fixRole`](batches-and-memory.md#several-work-roles-on-one-issue)). Its delivery
  queues the next round, in which every required reviewer reviews the new
  head commit.
- **Blocking comments at the Round Cap:** the issue and its pull request
  are labelled `needs-human`, and an action Notice, "Round Cap reached",
  links each of the latest ten rounds, oldest first (a review from it,
  preferring one that asked for changes). After more than ten rounds, the
  Notice says so: "Showing the latest 10 of 47 rounds."
- **A stalled loop gets a Premise Round, then escalates** (FR-28;
  Proofs, Plan Checks and Sweeps PRD, FR-160 to FR-163): from round 2, a
  round with blocking comments has stalled when
  - its blocking comments mostly repeat the previous round's: more than
    half of them are on a file a blocking comment of the previous round
    was on, sharing at least 60% of its words; or
  - the fix since the previous round barely changed the diff: fewer than 3
    lines added and deleted between the two rounds' head commits (a
    one-line edit counts 2), as GitHub compares them
    (`RepositoryClient.compareCommits`).

  These are plain rules (`stallOf`, in `@ai-office/orchestrator`). While
  the [Decision Model](ai-gateway.md#the-decision-model) is on, Jev judges
  in their place (FR-17), with the Manager's Gateway Key: given both
  rounds' blocking comments and the lines the fix changed, it judges the
  round converging (back to the coder), repeating or stalled (the Notice
  saying the Decision Model judged it so). When Jev cannot be asked, the
  rules judge.

  **The first stall** in a Review Loop doesn't go to the Owner. The work
  goes back to the coder as its one **Premise Round**: the reviewers'
  Handoff says so, and the App comments on the pull request, "**Premise
  Round** in AI Office", saying why. The coder's prompt has a "The
  Premise Round" section asking it, before it changes any code, to state
  its premise (what it believes about the blocking comments), test it
  directly with one command, and then fix the comments or rebut them with
  what the test showed. It ends with a `<premise>` block (`Premise:`,
  `Command:`, `Output:`), which AI Office comments on the pull request,
  adds to its Handoff, and gives the reviewers of the next round with the
  command and its output (masked, at most 4,000 characters). The
  Premise Round counts toward the Round Cap and the overall cap: one that
  reaches the Round Cap escalates as reaching the cap does.

  **A second stall** in the same Review Loop goes to the Owner as at the
  Round Cap, with a "Review Loop stalled again after its Premise Round"
  Notice. It says why, quotes the coder's premise, and shows the premise,
  command and output beside the links to each round. Each Premise Round
  is a `review.premise_round` event in the Activity Feed: `tested` when
  the coder delivers it, and `stalled_again` when the next round stalls
  again.

  **Stall detection can be turned off** per Floor (the Floor setting
  `stallDetection`, on by default; **Stall detection** in Floor
  Settings), for a Floor whose every round should run, such as one AI
  Provider coding and another reviewing for up to 100 rounds. Off, a
  round with blocking comments below the Round Cap always goes back to
  the coder, even when its comments repeat the previous round's or the fix
  barely changed anything: `stallOf` isn't consulted, Jev isn't asked (no
  Gateway request is made for it), there is no Premise Round, and no
  "Review Loop stalled" Notice is raised. Everything else still escalates to the Owner as before: the
  Round Cap, QA's Round Cap, the overall cap, conflicts between Roles and
  Token Caps.
- **A conflict between Roles escalates** (FR-30; [below](#conflicts-between-roles)):
  below the Round Cap, a round whose blocking comments reject the coder's
  fix for a QA failure goes to the Owner, before the stall rules are
  checked.

#### Owner rounds

The Owner can send work in flight back to the coder (Steering work in
flight PRD, FR-184 to FR-186;
[ADR 0022](../architectural-decision-record/0022-the-owner-steers-work-with-ai-office-comments-on-github.md))
with an [Owner Comment](#owner-comments) on the issue or its pull
request, such as "@ai-office use the existing formatPrice helper rather
than a new one", or, at `needs-human`, from AI Office with
[Send back to the coder](#send-back-to-the-coder).

- **Where it sends work back.** At `needs-work`, `needs-review`,
  `needs-qa`, `needs-docs` or `needs-human`, the issue goes to
  `needs-work` and the coder's work is queued. From `needs-human`, the
  label comes off the pull request too, and the issue's action Notices are
  dismissed: the Owner has answered them.
- **What the coder is given.** Its next round's prompt has a section, "The
  Owner's comments to act on first", ahead of any reviewers' blocking
  comments. Each Owner Comment is a blocking comment from the Owner,
  quoted, and an inline one keeps its file and line:
  "src/basket.ts line 1 (the Owner): use the existing formatPrice
  helper". It needs no Proof, even on a Floor that requires Proofs. Sent
  back from `needs-review`, the reviewers' last blocking comments are left
  out, as the coder had fixed them; from `needs-work` or `needs-human`,
  they follow the Owner's.
- **Running work finishes first.** A step running on the issue, such as
  a review round, QA or the coder's run, is never stopped. The send-back
  waits (`pending`, in `owner_send_backs`) and is applied as the step
  ends, from wherever the step left the issue, `ready-to-merge` included.
  A step of the issue's work that the running one queued meanwhile, such
  as QA's after an approval, ends at once. After a restart, a send-back
  left pending is applied before the issue's next step starts.
- **The Owner's round counts toward no cap.** The round of review of what
  the coder delivers is the **Owner's round**. It counts toward no Round
  Cap: not the Review Loop's, not QA's, not the overall cap, nor the Merge
  Policy's check that every cap was respected. The round of QA that
  follows it is part of it, and counts toward no cap either: a QA Round
  Cap Notice then reads "after 3 rounds, besides the Owner's 1". Stall detection ignores it:
  it is never judged stalled, and starts no Premise Round. So a Review
  Loop at its Round Cap minus one that the Owner sends back does not
  escalate if the Owner's round still has blocking comments: they go back
  to the coder, and the next round, the reviewers', can reach the cap. Its
  Notice then says so: "Round Cap reached: PR #2 (#1) still has blocking
  comments after 2 rounds, besides the Owner's 1." Token Caps apply to it
  as to any round: a coder paused at its cap stops at its safe point, and
  takes the Owner's comment up again when it resumes.
- **Shown as the Owner's.** The coder takes the Owner's Handoff, a
  `handoff` event from `owner`, saying the round is the Owner's. The App
  comments on the pull request, "**Sent back by the Owner** in AI Office",
  linking the comment. The coder's Handoff to the reviewers lists the
  Owner's comments as what to check, and the reviewers' Handoff after it
  starts "The Owner's round, which counts toward no Round Cap". The
  Scorecard records each as a hand-back from the Owner to the coder that
  took it (`ownerRounds`), and leaves the Owner's rounds out of the rounds
  to approval.
- **Nothing to send back.** At `ready-to-merge`, merged or closed,
  nothing moves, and the App replies "Nothing to send back: #14 is ready
  to merge" (or "is merged", or "is closed"), naming the issue or pull
  request the comment was on. An Owner Comment with nothing after
  `@ai-office` sends nothing back.

#### Send back to the coder

A pull request at `needs-human` need not be taken over on GitHub (FR-189).
Its action Notice on the [Notice Board](notices-and-skills.md#the-notice-board),
and its issue's card on the Floor's
[wall board](notices-and-skills.md#the-wall-board), offer **Send back to
the coder**. It opens a box for a note of up to 2,000 characters: what the
coder is to do, such as "QA is right, the empty-basket case must show the
message". **Send back** sends it; **Cancel** closes the box.

- **It does what an Owner Comment does at `needs-human`.** The issue goes
  to `needs-work`, the label comes off the pull request, and the issue's
  action Notices are dismissed: the Owner has answered them. The coder's
  next round takes the note first, as a blocking comment from the Owner
  needing no Proof, ahead of the reviewers'. That round is the Owner's: it
  counts toward no Round Cap, and stall detection ignores it, as above. The
  Owner's Handoff says the Owner sent it back "from AI Office".
- **GitHub keeps the record.** The App posts the note on the pull request,
  quoted under the heading "From the Owner, via AI Office:", followed by
  what "**Sent back by the Owner** in AI Office" says. It is one comment.
  The note is redacted before it is kept or posted. That comment is never
  read again as an Owner Comment: the App wrote it, and the Owner Comment
  reader passes over any comment under that heading, whoever GitHub says
  wrote it.
- **Only from `needs-human`.** At any other stage nothing is sent back,
  and the Owner is told where the issue is instead ("Issue #1 is at
  needs-review, not at needs-human: nothing was sent back."). To send back
  work at an earlier stage, write an Owner Comment.
- **API.** `POST /api/floors/:floorId/issues/:issue/send-back` with
  `{"note":"…"}`, for the Owner only (a signed-in session and its CSRF
  token). The note is trimmed and must be 1 to 2,000 characters, or the
  answer is `400`. It answers `{"from":"needs-human","when":"now"}` (or
  `"after_step"`, once a step running on the issue ends), `409
  not_needs_human` for an issue not at `needs-human`, and `404` for an
  unknown Floor (`registerSendBackRoutes` in the server; `sendBack` with
  `source: "ai-office"` and `onlyFrom: "needs-human"` in
  `@ai-office/orchestrator`).

#### Proofs

A Floor can require **Proofs** for blocking comments (the Floor setting
`proofsRequired`; **Proofs required** in Floor Settings; Proofs, Plan
Checks and Sweeps PRD, FR-152 to FR-159; ADR 0021). Existing Floors start
with it off. A new Floor from the Development, Mobile app,
Infrastructure, Design system or Data and analytics template starts with
it on, and from the others off. Floor configuration export and import
keep it. With it off, nothing below happens.

With it on, the reviewer's prompt has a "Proofs" section, and every
blocking comment needs one of three Proofs:

- **Command:** a shell command, and the text its output must contain to
  show the failure.
- **Test:** a test file to add, the command that runs it, and the text
  its output must contain.
- **Citation:** a Guideline by name, or one of the issue's Acceptance
  Criteria by id, with the words it quotes. It holds when the Guideline is
  one the reviewer was given, or the criterion is the issue's, and the
  quoted words are in it.

Command and Test Proofs run on a **throwaway copy** of the coder's work
(`createSandboxProofRunner`): a clone of the pull request's head commit
made with a read-only token, with no Git remote, in its own sandbox whose
environment has no GitHub token. A Test Proof's file is written only
inside the copy. A Proof never changes the branch. Each Proof has at most
5 minutes, and a round's Proofs at most 15 minutes together. A Proof
**holds** when its output contains the expected text. It **didn't hold**
when it ran and the text wasn't there. It **couldn't run** when it timed
out, its command wasn't found (exit status 127, or "command not found"),
or the sandbox failed.

A blocking comment whose Proof is missing, didn't hold or couldn't run is
posted as an **Unproven** nit, saying why ("Unproven: the Proof didn't
show the failure"), and blocks nothing. A round left with no blocking
comment approves. A proven comment is posted as "Blocking, proven", with
the Proof's output. The coder gets each proven comment with its Proof and
output; a Test Proof's test is offered as a regression test the coder may
add to the branch. When every Proof in a round couldn't run, the Owner
gets an action Notice, "Proofs couldn't run on web-shop PR #12: check the
sandbox". Each Proof is an event in the Activity Feed
(`review.proof_held`, `review.proof_failed` or
`review.proof_could_not_run`), with its output cut to 4,000 characters
and masked.

**Handoffs** (FR-26) carry a short structured summary, never a transcript:
what changed, what to check, and known risks. They are kept in `handoffs`,
and each is a `handoff` event when its receiving Agents take it. An Agent
may also propose entries for the [repository's memory](batches-and-memory.md#repository-memory)
and for its [Role's memory](batches-and-memory.md#office-wide-and-role-memory) in its Handoff,
which are kept apart from it:

- **Work Role to work Role**, when a Plan gives an issue several in
  turn: emitted as the next Role's Agent starts, and quoted in its
  prompt.
- **Coder to reviewers**, emitted to each reviewer as a round starts, and
  given to them in their prompts. The coder writes it at the end of its
  run, in a `<handoff>` block its prompt asks for; what it leaves out is
  filled in from its commits and the issue (or the comments it fixed).
- **Reviewers to coder**, emitted as the coder starts its fix: who asked
  for changes, the blocking comments, the nits left aside, and how many
  rounds are left.
- **Reviewers to QA**, on approval, with the nits left aside: emitted as
  QA starts, and given to it in its prompt.
- **QA to coder**, when its checks fail: what failed, how to reproduce it,
  and how many rounds of QA are left; **QA to the designer** (on a Floor
  with one) or **to docs**, when they pass, emitted as that Agent starts.
- **Designer to coder**, when the UI needs changes it did not make itself:
  what it found, the changes to make, and how many rounds of design review
  are left; **designer to docs**, when the UI passes.
- **Docs on**, to `ready-to-merge`: what it documented.

A round interrupted by a restart, or by a reviewer that failed, carries on
at the same head commit: only the reviewers without a verdict there review
again. A round can send an issue back before its coder's own work has
ended; the work queue adds the fix once that work ends.

### Reviewer trials

A Reviewer Trial compares reviewer Models over past pull requests whose bugs
you already know, so you can choose a Model on evidence. It is in Floor
Settings, under **Reviewer trials**.

1. **Add Known Bugs.** Give the pull request's number, the file, the line and
   what was wrong. AI Office keeps the commit it last reviewed (or the pull
   request's head, if it never did) and the issue as you had approved it then.
   So later pushes and edits change nothing.
   Pull requests that broke the default branch, and whose revert you merged or
   whose fix you asked for, are listed under **Found by Merge Watch**. Select
   **Use**, then give the file and line that were wrong.
2. **Start a trial.** Choose two to four Models and a token limit: 500,000 for
   all of them together, unless you change it. It takes at least 5 Known Bugs.
   With fewer than 10 the results say **Too few to compare**.
3. **Read the results.** For each Model: the Known Bugs it caught, its wrong
   blocks, answers that could not be read, tokens and estimated cost.

**How it is counted:**

- **Caught:** a blocking comment on the bug's file, within 10 lines of it.
- **Wrong block:** a blocking comment near no Known Bug. You can read each one,
  as it may have found a bug you didn't know of.

**What the Models are told:** a live review's prompt, the same for each. It
says nothing of a trial or a bug. Your Guidelines and the memory are left out,
because either may have been written about the bug.

**What it touches:** nothing on GitHub, no issue, and not the Scorecard. The
calls go through the AI Gateway as the Floor's first reviewer's, so they do
count in Analytics, that Agent's Token Caps and your AI Accounts' usage.

**When it stops early:** if the tokens left would not cover the next pull
request for every Model, if you stop it, if a Model can't be asked, or if AI
Office restarts. It then compares the pull requests every Model finished.

### Coder Trials

A Coder Trial has two or three Set-ups (a Model, instructions, Skills, and
whether [Brief Output](#brief-output) is on) do
the same finished issues again, and scores each by the tests that were merged
at the time. So you can change a coder on evidence. It is in Floor Settings,
under **Coder trials**. It needs sandboxes, and a test command on the Floor.

1. **Find issues that qualify.** AI Office runs each finished issue's own
   tests twice: on the commit it started at, where they must fail, and on the
   merged change, where they must pass. No Model is asked. An issue qualifies
   only if one pull request of its own closed it and added or changed tests.
   The others are listed with the reason.
2. **Choose the issues.** The newest are suggested, spread across Sizes. A
   trial takes 5 to 20. With fewer than 10 its results say **Too few to
   compare**.
3. **Choose the Set-ups.** The first is always the live Agent's. Add one or
   two more, and a token limit: 2,000,000 for the whole trial, unless you
   change it.
4. **Read the results.** For each Set-up: issues passed, in all and by Size,
   tokens, estimated cost and time. Open an attempt to read its diff and test
   output. If a failure was unfair, because the change was right but the tests
   wanted a name the issue never gave, mark it. The figures show both before
   and after.
5. **Use this Set-up.** For all issues, or only for issues of the Sizes you
   choose. AI Office asks you to confirm, and **Put back** undoes it. The
   Agent's own page lists what it keeps for each Size. Nothing changes the
   live Agent unless you do.

**Brief Output belongs to the Floor,** not to one Agent or Size. So using a
Set-up that differs in it changes it for every Agent on the Floor, and only when
you use the Set-up for all issues. The confirmation says so, and **Put back**
undoes both. The hidden tests' own output is kept whole under every Set-up.

**What an attempt is given:** the repository as it was when the work began,
with no later commit and no remote; the issue as you had approved it then; and
the usual coder's prompt, which says nothing of a trial. The merged tests are
put into a separate copy only after the Agent has stopped, over any of the
same name that it wrote.

**What an attempt cannot do:** reach GitHub, the web, an MCP Server or a
Secret of the Floor. So an Agent that relies on web search or MCP Servers does
worse here than in its live work, under every Set-up alike. The memory and
your Guidelines are left out too, as either may have been written about the
very change.

**What a trial cannot rule out:** package registries stay reachable, because
the tests need their packages. If your repository publishes itself as a
package, a later version there could hold the change.

**What it touches:** nothing on GitHub, no issue, no memory, and not the
Scorecard. Its tokens count in Analytics, in the Agent's Token Caps and in
Spend Caps. Its start and end are in the Activity Feed.

**When it waits or stops:** one trial runs at a time on a Floor, and live work
goes first. It stops if the tokens left should not cover the next issue for
every Set-up, if a cap is reached, if you stop it, or if AI Office restarts.
It then compares the issues every Set-up finished. An issue whose sandbox
broke is left out for every Set-up, and is not a failure.

### Model Recommendations

AI Office suggests the cheapest Model that does an Agent's work of one Size well
enough. The suggestions are in Floor Settings, under **Model Recommendations**
([PRD](../product-requirements-document/model-recommendations.md)). They are
sums over this Floor's Scorecard, and no Model is asked.

**What it needs.** At least 20 finished issues of that Size behind today's Model
and the other one. The other's merged rate may be at most 5 percentage points
lower, and each merged issue must cost at least 30% less.

**What it says,** for each Agent and Size:

- **Recommended:** the Model, with the expected change in merged rate and cost.
  Select **Use this Model** and confirm. Only issues of that Size change; the
  Agent keeps its own instructions and Skills.
- **Try it first:** a cheaper Model has fewer than 20 such issues here. Run a
  [Coder Trial](#coder-trials) with it. This is offered for coders only.
- **Too little evidence:** how many more finished issues are needed.

**To undo it,** put `setups` back in the Activity Feed, or clear that Size in the
Agent's settings.

**How issues are counted.** An issue counts once, for the Model that used most of
its tokens, and all its cost goes with it. So the small helper calls an agent
tool makes with another Model are not mistaken for that Model's work. Competing
Attempts that lost are left out. A merged rate says little of how well a reviewer
reviews, so run a [Reviewer Trial](#reviewer-trials) before changing one.

### Competing Attempts

Two or three Models can each make the first attempt at a hard issue, and only
the best becomes the pull request. It is off until you turn it on, in Floor
Settings, under **Competing Attempts**
([PRD](../product-requirements-document/competing-attempts.md)).

**Turn it on.** Choose which issues compete, 2 or 3 attempts, and a different
Model for each:

- **Large issues, and those I label compete.** Large is the Size the Manager
  gave the issue.
- **Only issues I label compete.** AI Office adds the `compete` label to the
  repository. It counts only when you add it yourself.

**What happens:**

1. The issue's coder makes each attempt, one after another, with the same
   prompt and a sandbox and clone of its own. None is pushed.
2. Each attempt's tests run in a fresh sandbox, on a copy of what it
   committed. That sandbox has no Gateway Key and no GitHub token, and gets the
   Floor Secrets ticked for work. An attempt whose tests fail is ruled out. With
   no test command, none is, and the results say so.
3. With two or more left, one reviewer of the Floor picks. It sees the issue and
   each diff as A, B or C in random order, and nothing that says which Model
   wrote which. If its answer can't be read twice, the smallest change is taken.
4. The winner becomes the pull request and goes through review, QA and docs as
   usual. The others are deleted once their diffs are kept. If review sends it
   back, the coder fixes it with its own Model.

**When every attempt fails its tests,** the one with the fewest failing tests
carries on, and a Notice tells you.

**What it costs.** Each attempt costs what working the issue once does, and takes
as long. If a Token Cap or Spend Cap might not cover them all, the issue is
worked once and the Activity Feed says why. The guess is what issues of that Size
used on this Floor in the last 90 days, or 400,000 tokens an attempt with none.

**What you see.** Under **Issues**, for each one: every attempt with its Model,
tests, tokens and estimated cost, who chose and why, and the cost together. Open
**Diffs and test output** to read them. They are kept for 90 days. The Scorecard
counts attempts won and lost; a lost one is not a failure.

**What does not compete:** fixes in the Review Loop, issues of a Batch that ships
as one pull request, issues worked by several Roles in turn, and an issue whose
branch is already on GitHub.

**If AI Office stops part-way,** the attempts are thrown away and the issue is
worked again.

### QA

Work at `needs-qa` is done by the Floor's QA Agent (`createQaFlow`; PRD
FR-19, FR-28, §5 scenario 4), once every required reviewer approved. A
Floor without a QA Agent skips the stage: approval moves the issue on to
`needs-docs`, or `ready-to-merge` without a docs Agent.

1. **In a sandbox, on the pull request's branch.** The QA Agent holds the
   issue, takes the reviewers' Handoff, and works from a prompt
   (`qaPrompt`) that asks it to run the Floor's test command, add tests
   where the change has none (committing them, never changing the code
   under test), and exercise a web UI with Playwright when the repository
   has one. The issue and the Handoff are quoted, as for the coder. For
   an issue filed from a Spec, it also proves each of the issue's
   Acceptance Criteria with a test of its own, property-based where a
   property fits ([how](guidelines-specs-and-hooks.md#what-agents-get-of-a-spec)).
2. **Its report.** It ends with a `<qa-report>` block: `Result: pass` or
   `fail`, a summary, and for a failure the steps that reproduce it
   (`parseQaReport`); for an issue filed from a Spec, every criterion's
   id with pass or fail, where one failed or left out fails the round. A run without a valid one is asked for it once
   more, as a reviewer's answer that is not a verdict is: one model call
   through the AI Gateway with the Agent's own Gateway Key, quoting its
   last message and asking for the block alone, in its form (`askAgain`).
   The call is attributed to the Agent and the issue and counts against
   its Token Caps like any other; a run that ended with its report makes
   none. If the answer has no valid block either, the Agent is blocked
   ("Agent blocked: … gave no QA result …, even when asked again"), and
   the issue stays at `needs-qa`.
   **The repository's `verify` Skill.** When the repository has its own
   `.agents/skills/verify/SKILL.md` (written by
   [`/verification-skill`](notices-and-skills.md#writing-skills-sweeps-and-the-verification-skill),
   say), QA's prompt tells it to follow that Skill to start, seed and
   exercise the app. Its report then says, under `Verification:`, whether
   it followed it, and lists any step that failed, each on a `- ` line.
   The App's comment on the pull request shows the same. With no `verify`
   Skill, or only an office one, the prompt and the report are unchanged.
3. **Tests it added are pushed** as the coder's commits are (as the Owner,
   with its `Agent:` trailer), and the App comments the result on the
   pull request ("**QA passed**" or "**QA failed**", with the steps). Each
   round is kept in `qa_reports`, and is a `qa.reported` event in the
   Activity Feed.
4. **A pass** moves the issue on (`needs-docs` and its docs Agent, below,
   or `ready-to-merge`), with QA's Handoff; on a Floor with a designer, it
   stays at `needs-qa`, let go, and the [designer](#the-designer)'s work is
   queued. **A failure** goes back to `needs-work` with a Handoff:
   the coder's next prompt has a "QA feedback to fix" section with what QA
   found and the steps, quoted. Its fix goes through review again, then QA.

QA has its own **Round Cap of 3**, and an **overall cap per pull request**
counts its rounds of review and QA together: one fewer than the two caps
together (the Round Cap plus 2, so 12 by default, and 102 at a Round Cap
of 100). A QA failure at either
labels the issue and pull request `needs-human` with an action Notice,
"QA Round Cap reached" or "Overall cap reached", linking each round of
review and QA in order. (A review can never reach the overall cap first:
it sends work back only below its Round Cap, when QA has failed at most
twice.)

A QA Agent paused at a Token Cap stops at its run's end, keeps the tests it
committed, and its work waits, as the coder's does.

#### What QA measures

A Floor can have AI Office measure more of each pull request around QA's
round, all off by default: [Test Strength](quality-gates.md#test-strength)
and [Regression Budgets](quality-gates.md#regression-budgets) before QA
reports, and [Exploratory QA](quality-gates.md#exploratory-qa) once it
passes.

### Visual Evidence

So the Owner can judge a visual change without running anything, QA also
captures the screens a pull request changes, before and after (Seeing the
change PRD, FR-250 to FR-256; `createVisualEvidence`).

- **What QA takes.** Once its checks are done, it starts the app as the
  repository's `verify` Skill says, or as the repository documents, and
  captures each changed screen at 1280 px and 390 px wide, on the pull
  request's base ("before") and on its head ("after"), up to 20 screens. A
  new screen has only an "after". The sandbox images have Chromium and
  Playwright for it.
- **It never blocks.** A change with no screens says "No screens changed".
  When the app does not start, the evidence says "No screenshots", with the
  reason, and the issue moves on with QA's own result.
- **What is accepted.** QA saves the images in a directory of its own,
  mounted beside the clone, with a manifest naming each, so none is
  committed. AI Office takes only PNG, JPEG and WebP images, recognised by
  their content rather than their name, up to 4 MB each, 80 images and
  60 MB in all. It follows no link out of the directory.
- **The designer** gets QA's screenshots read-only, and adds any it takes
  to the same evidence. One that shows an older commit than the pull
  request's head as QA or the designer last saw it is marked **Not the
  latest**. QA's next round replaces them all.
- **Where they are shown.** In the action Notice, beside **Approve and
  merge**, and on the pull request's own page in AI Office, each with its
  screen, width and commit. The App's comment on the pull request links to
  that page and says it needs the Owner's sign-in. It embeds no image:
  they are kept in AI Office (`visual_evidence_images`), and only the
  signed-in Owner is sent one.
- **How long.** 30 days, unless the Owner changes it in General Settings'
  [Retention](running.md#retention) card. The **Storage** card shows what
  they take.

### Previews

To try a change rather than look at it, the Owner presses **Open preview**.
AI Office runs the pull request's branch in a container of its own and
opens it in a new tab (Seeing the change PRD, FR-257 to FR-266, ADR 0025;
`createPreviews`).

**Setting them up.**

- Each Floor needs a **Start command** and a **Port**, in its settings
  (`previewCommand` and `previewPort` in `PATCH /api/floors/:floorId`).
  The command runs after the Floor's setup command, in a fresh clone, and
  keeps running. The app must listen on `0.0.0.0`: `HOST` and `PORT` are
  set to say so. **Suggest Start command and Port** asks the Manager to
  read them from the repository's `verify` Skill, `package.json` or
  README. Only the Owner saves them.
- AI Office needs a **preview domain**, in General Settings' **Previews**
  card (`GET` and `PUT /api/office/previews`). It must be a different site
  from AI Office's own address: with AI Office at `office.example.com`,
  `previews.example.net` will do, but `previews.example.com` is refused.
  A local install needs none: it uses `*.localhost`. See
  [Deploying to EC2](../processes/deploying-to-ec2.md#previews) for its DNS
  and certificates.
- Until both are set, **Open preview** says what is missing.

**Opening one.** The button is wherever AI Office shows an open pull
request: its Notice, its issue's card on the wall board and in the 2D
Office, the Branches page, and the pull request's own page. Only the
signed-in Owner can start one, and it runs the head at that moment. The new
tab shows the start and its output, then goes on to the app. The link in it
works once, within a minute, for that Preview only.

**Its state.** Beside the button are its state (starting, running, failed
or stopped), the commit it runs, and how many commits it is behind the
pull request. **Restart** runs the new head; nothing restarts by itself. A
start that fails says why and keeps its recent output, redacted. Starting,
running, stopping and failing are in the Activity Feed.

**Stopping.** A Preview stops after 30 minutes without a request, when its
pull request closes, on **Stop**, when its app ends, and when AI Office
restarts. Its container, network and files go with it. One runs at a time
unless the **Previews** card allows more, up to 10. They take no sandbox
from the Agents' limit.

**At approval.** When the Owner has opened a Preview of the pull request,
but not of the commit about to merge, the Notice says so beside **Approve
and merge**: "You previewed c0ffee1, not d00d1e5, the commit about to
merge."

**What it can reach.** The branch is an Agent's code, not yet merged, so it
is kept apart:

- It is on a network of its own with no route out. The **preview relay**
  is the only way in, and the only way out: over HTTPS, to the hosts
  `SANDBOX_EGRESS_HOSTS` names. It cannot reach another Preview, the AI
  Gateway, Postgres or the instance metadata address.
- It holds no Gateway Key and no GitHub token. It gets only the
  [Floor Secrets](floors-and-agents.md#floor-secrets) ticked for
  **Preview**. Its pages run in the Owner's browser, which can send what
  they know anywhere, so tick only test credentials.
- AI Office's cookies and address never reach it, and AI Office's API
  refuses every request that comes from its pages, or from any other
  site's.

### Conflicts between Roles

When QA and the reviewers hold opposite positions on a pull request,
sending it round again only bounces the coder between them, so AI Office
stops the loop and hands it to the Owner (PRD FR-30): the issue and its
pull request are labelled `needs-human`, and an action Notice, "Review Loop
conflict between Roles: …", links each round of review and QA and shows
both positions side by side, each in its own words with a link to where it
was said. Two shapes count, by plain rules (`qaConflictOf` and
`reviewConflictOf`, in `@ai-office/orchestrator`; the Decision Model is not
asked):

- **QA against the reviewers.** QA fails a pull request that every reviewer
  approved in both of the last two review rounds, and its failure repeats
  the one before (its summary and steps sharing at least 60% of their
  words, as the stall rule compares comments). The Notice shows the
  reviewers' approval, then QA's failure with its steps. A failure that is
  new each round is not a conflict: it goes back to the coder, up to QA's
  Round Cap.
- **The reviewers against QA.** QA failed a round the reviewers approved,
  the coder fixed it, and the next review round has blocking comments,
  more than half of them on files the fix changed (as GitHub compares the
  head QA checked with the new one). The Notice shows QA's failure, then the
  reviewers' blocking comments. Blocking comments on something else are
  the Review Loop's own, and the coder fixes them as usual.

The caps come first: a round that also reaches the Round Cap, QA's Round
Cap or the overall cap is reported as that cap.

### The designer

On a Floor with a designer Agent (the Role library's built-in `designer`
Role, in the work Stage: added in Floor Settings, or in a starting team
such as Design system's), the designer reviews a pull request's UI once QA
has passed it (`createDesignFlow`; PRD FR-10, FR-18), besides taking its
share of the work as a work Role. It works on the QA Stage's label,
`needs-qa`, after the QA Stage's Agents (ADR 0003: the four Stages stay
fixed), so its work is queued with the Role `designer` (`designerRole`)
and goes only to designers. On a Floor with a
designer but no QA Agent, it takes the reviewers' approval instead. A Floor
without a designer skips it.

1. **In a sandbox, on the pull request's branch.** The designer holds the
   issue, takes QA's Handoff (or the reviewers'), and works from a prompt
   (`designPrompt`) that asks it to find the repository's style guide (a
   style guide or design document, design tokens, a theme or Tailwind
   configuration, the components the UI already uses; without one, the
   UI's existing look), read the branch's diff, start the UI as the
   repository does, and **take screenshots with Playwright** of each screen
   the change touches, at 1280 px and 390 px and in each state it adds.
   It starts from the screenshots QA took, and the ones it takes join
   them in the pull request's [Visual Evidence](#visual-evidence), never in
   a commit. It reviews them against the guide: colours, typography,
   spacing and alignment, components, states, phones and accessibility.
   A repository without a UI, or a change that touches none, passes.
2. **Its own fixes.** Small, contained styling fixes (CSS, a component's
   classes or props, design tokens) it commits itself, as `style` or `fix`
   commits; they are pushed as the Owner's commits with its `Agent:`
   trailer. Anything larger, or anything that changes what the UI does, it
   reports as changes for the coder.
3. **Its report.** It ends with a `<design-review>` block: `Result: pass`
   or `changes`, a summary, and for changes the numbered findings (screen,
   what is wrong, what the guide says, the component or CSS change)
   (`parseDesignReport`). A run without a valid one is asked for it once
   more, as QA's is, through the AI Gateway with the designer's own
   Gateway Key. If the answer has no valid block either, the Agent is
   blocked ("Agent blocked: … gave no design review …, even when asked
   again"), and the issue stays at `needs-qa`.
4. **The App comments the result** on the pull request ("**Design
   approved**" or "**Design changes requested**", with any fixes it made
   and the changes for the coder). Each round is kept in `design_reviews`
   and is a `design.reported` event in the Activity Feed, linking the
   comment.
5. **A pass** moves the issue on (`needs-docs`, or `ready-to-merge`) with
   its Handoff. **Changes** go back to `needs-work` with a Handoff to the
   coder: its next prompt has a "Design feedback to fix" section with what
   the designer found and the changes to make, quoted. The fix goes
   through review and QA again, then the designer.

The designer has its own **Round Cap of 3** (`designRoundCap`): changes
still asked for in round 3 label the issue and pull request `needs-human`
with an action Notice, "Design Round Cap reached", linking each round of
review, QA and design in order. A designer paused at a Token Cap keeps the
fixes it committed, and its work waits.

### Docs

Work at `needs-docs` is done by the Floor's docs Agent (`createDocsFlow`;
PRD FR-18, FR-19), once a pull request has passed review and QA (and the
designer, on a Floor with one). A Floor
starts without one, and a Floor without a docs Agent skips the stage: QA's
pass (or the reviewers' approval, without QA) moves the issue straight to
`ready-to-merge`.

- **A small Model by default.** A docs Agent added without a Model of its
  own uses its AI Provider's small Model (`claude-haiku-5-5` for Claude;
  `smallModels` in `@ai-office/shared`), or the AI Provider's default
  where none is known. The Agent editor changes it like any other.
- **In a sandbox, on the pull request's branch.** It holds the issue, takes
  QA's Handoff (or the reviewers'), and works from a prompt (`docsPrompt`)
  that asks it to read the branch's diff from the default branch, update
  the README where the change affects it, add a changelog entry if the
  repository keeps one, and add or update the docstrings of the code the
  change adds or changes, changing documentation only.
- **Pushed, then `ready-to-merge`.** What it commits is pushed as the
  Owner's commits with its `Agent:` trailer, as the coder's are, and the
  issue moves to `ready-to-merge` with its Handoff (its `<handoff>` block,
  filled in from its commits and the Handoff it took), where the Floor's
  [Merge Policy](#the-merge-policy) takes it. A run that changes
  nothing still moves on: nothing needed documenting.
- A run that fails blocks the Agent with an action Notice, leaving the
  issue at `needs-docs`; a docs Agent paused at a Token Cap keeps what it
  committed, and its work waits.

### The Merge Policy

Work at `ready-to-merge`, queued by whichever stage passed the pull request
last (review, QA or docs), decides what becomes of it (PRD FR-29, FR-49;
§5 scenario 3; `createMergeFlow` in `@ai-office/orchestrator`). No Agent
does it and it uses no sandbox: it only asks GitHub, as the App. Each
Floor's **Merge Policy** is in its settings (`mergePolicy` in `PATCH
/api/floors/:floorId`):

- **Send to me** (the default): an action Notice, "PR #N awaiting your
  approval", links the pull request, the issue, its CI run and each round
  of review and QA, and offers **Approve and merge**
  (`approve_and_merge`). It is raised once, however often the work runs.
- **Merge automatically** (`auto_merge`): the GitHub App merges the pull
  request only when its gate lets it (ADR 0002; plain rules, `heldBack`
  and `ciOf`):
  - every required reviewer approved it in the latest round of its Review
    Loop (one made a required reviewer since has not), and approved the
    head commit it merges, not an earlier one;
  - no blocking comments remain from that round;
  - its CI passed: on its head commit, every check run passed (`success`,
    `neutral` or `skipped`, a check run again by its latest run), and
    every check the base branch requires ran (its branch protection's
    required status checks and its rulesets', `requiredChecks`);
  - no cap was exceeded: its review rounds are within the Floor's Round
    Cap, its rounds of QA within QA's, both together within the overall
    cap, and no Token Cap was reached on its work (a `cap.reached` event
    naming the issue).

  It waits for CI to finish, looking every 30 seconds for up to half an
  hour, and for up to five minutes for a first check to start when the
  branch requires none. A check that fails is final at once, and a
  condition other than CI that fails does not wait for CI. Then the App
  merges the head CI passed on (a newer head is refused, and checked
  first, the gate included), with a merge commit, so each of the Agents' commits stays the
  Owner's with its `Agent:` trailer; an info Notice, "PR #N merged
  automatically: …", records it. Otherwise the pull request goes to the
  Owner as with "send to me", the Notice saying why: "PR #2 awaiting your
  approval: not merged automatically, as CI check "test" failed.", linking
  the failed run.
- **Merge automatically up to a Risk Score I choose**
  (`auto_merge_up_to`, with `mergeUpTo` `low` or `medium`): as **Merge
  automatically**, with every check and hold below, and one condition more:
  the pull request's [Risk Score](quality-gates.md#risk-score) is no higher
  than the one chosen, Low by default. A higher one goes to the Owner with
  its reasons. On every other Floor the score is shown and decides nothing.
- **A failure of only quarantined tests** does not count as failed CI, here
  or for Merge Watch, once the Owner put them in
  [Quarantine](quality-gates.md#flaky-tests).
- **Commits after the approval.** QA's tests, the designer's fixes and
  the docs Agent's changes are pushed after the reviewers approved, and
  an approval counts only for the head it was given for. So when all that
  stands in the way of an automatic merge is commits pushed since the
  reviewers approved, the issue goes back to `needs-review` with the
  Handoff that brought it to `ready-to-merge`, and every required
  reviewer reviews the head in a new round of the Review Loop. Their
  approval brings it straight back to `ready-to-merge`, past QA and docs,
  which have passed already; blocking comments send it to the coder, and
  the fix goes through QA and docs again. Such a round is never counted
  as stalled, since it follows an approval rather than a fix. When the
  Review Loop has no round left (the Round Cap, or the overall cap of
  review and QA together), the pull request goes to the Owner instead:
  "… not merged automatically, as commits were pushed after Grace
  approved it." Nothing is merged by policy that its reviewers were not
  shown (pen-test finding P1-1).
- **What CI runs is the Owner's to merge.** A pull request that changes
  what the repository's CI runs is never merged automatically, on any
  Floor and whatever its label: it goes to the Owner, "… not merged
  automatically, as it changes what CI runs." CI runs what the pull
  request itself says, so neither CI passing nor the reviewers are a
  check on it (pen-test finding P1-2). These are plain rules on the paths
  it changes (`runByCi` in `owner-only.ts`), a renamed file's old path
  too, at any depth and in any case:
  - CI definitions and Git hooks: `.github/`, `.gitlab-ci.yml`,
    `.circleci/`, `.buildkite/`, `Jenkinsfile`, `.husky/`,
    `.pre-commit-config.yaml` and the like;
  - scripts: anything under `scripts/`, `script/`, `ci/` or `bin/`, and
    any shell, PowerShell or batch script;
  - dependencies and the toolchain: `package.json`, every lock file,
    `pnpm-workspace.yaml`, `.npmrc` and every other `.…rc` file,
    `.nvmrc`, `.yarn/`, and their counterparts for Python, Ruby, Rust,
    Go, the JVM, PHP and dbt (`pyproject.toml`, `conftest.py`,
    `Gemfile`, `Cargo.toml`, `go.mod`, `build.gradle`, `pom.xml`,
    `dbt_project.yml`…), `Makefile`, `Dockerfile` and compose files;
  - tools' settings: every `*.config.*` and `*.workspace.*` file
    (`vitest.config.ts`, `eslint.config.js`, `playwright.config.ts`…) and
    `tsconfig*.json`.

  The code under test, the tests and the documentation are not among
  them: those are what the reviewers review. A pull request that changes
  more files than GitHub lists (3,000) goes to the Owner too, since what
  it leaves out could be anything.
- **What no reviewer could be shown is the Owner's to merge.** A pull
  request whose whole diff a reviewer's prompt cannot carry (longer than
  100,000 characters, or than the Floor's required reviewers' context
  windows hold, or with a file GitHub shows no diff of) goes to the
  Owner, "… not merged automatically, as no reviewer can be shown it in
  full (…)", whatever approvals it has (pen-test finding P1-11;
  `notShownInFull`, with the review Stage's own limit,
  `reviewersDiffLimit`, so the two never disagree). The review round sends it to the Owner before any
  reviewer is asked, so this catches an approval recorded otherwise, such
  as before the check existed.
- **What later Agents read is the Owner's to merge.** In the same way, a
  pull request that changes what later Agents read as memory, Skills or
  their agent tool's instructions and settings goes to the Owner, "… not
  merged automatically, as it changes what later Agents read as memory,
  Skills or instructions." (pen-test finding P1-3; `readByAgents` in
  `owner-only.ts`). The repository's memory changes only through the
  Manager's curation and the Owner's merge (FR-53), and a Skill reaches
  Agents only once the Owner has reviewed it (FR-76): an Agent's own pull
  request changes neither by policy. These are anything under `.agents/`
  (the memory, `.agents/MEMORY.md`, and the repository's Skills),
  `.claude/`, `.codex/` or `.opencode/`, and every `CLAUDE.md`,
  `CLAUDE.local.md`, `AGENTS.md`, `AGENTS.override.md`, `.mcp.json` and
  `opencode.json`, at any depth and in any case.
- **The Guidelines and Specs are the Owner's to merge.** An Agent never
  changes its own rules: a Guideline or Spec an Agent wrote that the
  Merge Policy merged would bypass the Owner
  ([ADR 0014](../architectural-decision-record/0014-agents-follow-only-guidelines-the-owner-approved.md)).
  So a pull request that changes anything under `.agents/guidelines/` or
  `.agents/specs/` goes to the Owner on any Floor and whatever its label,
  as one that changes the repository's memory does, and the Notice names
  them on their own: "… not merged automatically, as it changes the
  Guidelines, which only you approve.", "… as it changes the Specs, which
  only you approve." or, for both, "… as it changes the Guidelines and
  Specs, which only you approve." (Guidelines, Specs and Hooks PRD,
  FR-110; `changesGuidelines` and `changesSpecs` in `owner-only.ts`).
  Like the rest, these match a renamed file's old path too (moving a
  Guideline out of the folder changes the Guidelines), at any depth and
  in any case; a folder elsewhere called `guidelines/` or `specs/`, such
  as `docs/guidelines/`, is not among them. Merging such a pull request
  is the Owner's approval of the Guidelines it changes ([Only the version
  the Owner approved](guidelines-specs-and-hooks.md#only-the-version-the-owner-approved)).
- **Owner-only Paths and the changed-lines limit are the Owner's own.**
  Beside what AI Office never merges, each Floor's settings hold a list
  of **Owner-only Paths** and an optional **changed-lines limit**
  (`ownerOnlyPaths` and `changedLinesLimit` in `PATCH /api/floors/:floorId`;
  Scorecards PRD, FR-122 to FR-125; `owner-only-paths.ts`). Both are empty
  by default, so a Floor that sets neither merges as before, and both are
  in configuration export. An Owner-only Path is a glob from the top of
  the repository, read as a Guideline's `fileMatchPattern` is (`*`, `**`,
  `?`, `[…]` and `{a,b}`), but whatever its case: `src/auth/**` holds
  `src/auth/session.ts` and `src/auth/tokens/jwt.ts`, but not
  `lib/src/auth/x.ts` (`**/auth/**` would), nor `src/authors.ts`. A
  pull request that changes a matching file (a renamed file's old path
  too, so moving a file out counts) is never merged automatically: "…
  not merged automatically, as it changes `src/auth/session.ts`, an
  Owner-only Path (`src/auth/**`)." Nor is one whose changed lines (lines
  added plus lines removed, as GitHub counts them) go over the limit: "…
  as it changes 812 lines, over the Floor's limit of 500." Well-known
  lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`,
  `Cargo.lock`, `poetry.lock`, `go.sum`, `Gemfile.lock` and the like) are
  not counted, nor are files the base branch's `.gitattributes` marks
  `linguist-generated`, as GitHub collapses them in a diff; it is read
  from the base branch so a pull request cannot mark its own files
  generated. No label or per-issue setting loosens them, the Owner's
  `ai-office:auto-merge` included. Each pull request held back is a
  `pull_request.held_back` event in the Activity Feed, naming the file and
  glob or the lines and limit, once for each head the Owner is asked
  about; each change to the settings is a `config.changed` event. They
  are set in the Floor admin's **Settings**: one glob a line, and the
  limit, empty for none.
- **What a chat request built is the Owner's to merge.** An issue a chat
  request's Batch holds goes to the Owner whatever the Floor's policy,
  "… not merged automatically, as it was filed for a chat request." on an
  auto-merge Floor (pen-test finding P2-3, ADR 0009): its Plan was written
  by the Manager's session after reading content anyone may have planted.
  Only the Owner's own `ai-office:auto-merge` on the issue waives it. A
  Batch handed over by "complete issues" keeps the Floor's policy.
- **Per issue**, a label overrides the Floor's policy:
  `ai-office:manual` sends the pull request to the Owner, and
  `ai-office:auto-merge` merges it automatically (still through the gate).
  `ai-office:auto-merge` counts only when the Owner added it (the
  Owner's GitHub login, from General Settings' **Intake** card): anyone may ask for
  the Owner's approval, but only the Owner may waive it. With both labels,
  the Owner decides.
- **Approve and merge** has the App merge the pull request with a merge
  commit, as the Owner approved it: the gate is not asked again, though
  GitHub's branch protection still is. It merges only the head the
  Notice was raised for, which the Notice names, and tells GitHub so. If
  the branch has moved on since (anything pushed after the Owner was
  asked, an Agent's later work included), nothing is merged: the Notice
  is closed and a new one asks about the new head, "PR #N awaiting your
  approval: its branch moved on to abc1234 since you were last asked". If
  the issue has left `ready-to-merge` (it went round the Review Loop
  again, say), nothing is merged and the Notice is closed. When the pull
  request is sent to the Owner again for another head, the Notice for the
  old one is closed. If GitHub refuses (say the branch needs an approval
  count), or the pull request was closed, the Notice stays with the
  reason; one the Owner already merged on GitHub just closes.

Each merge is a `pull_request.merged` event (`by`: `app`, or `owner` for
Approve and merge) and an info Notice saying who merged it. GitHub closes
the issue through the pull request's `Closes #N`. For an automatic merge,
protect each Floor's default branch to require CI, but not an approval
count (ADR 0002): the App cannot approve its own pull request. [Setting up
a Floor](../../docs/processes/setting-up-a-floor.md#6-protect-the-default-branch)
has the protection for each Merge Policy, setting by setting.

### Merge Watch

A pull request can pass on its own branch and still break the default
branch once it is merged beside others. **Merge Watch**
([PRD](../product-requirements-document/merge-watch.md), FR-202 to FR-214;
[ADR 0024](../architectural-decision-record/0024-ai-office-prepares-a-revert-and-the-owner-merges-it.md);
`createMergeWatch` in `@ai-office/orchestrator`) reads the checks on each
Floor's default branch after every change to it, whoever made it: a merge
by AI Office, a merge by you, or a direct push. It uses no tokens until you
ask for a fix.

It is on for every Floor. **Merge Watch**, beside the Merge Policy in the
Floor's settings (`mergeWatch` in `PATCH /api/floors/:floorId`, and in the
exported configuration), turns it off: AI Office then stops watching that
Floor, closes the Notice and lets the merges it held go through the gate.
A repository whose default branch has no checks has nothing to watch: the
settings and the wall board say "Not watched: no CI on the default
branch", and nothing is raised.

- **When it looks.** At once on a [webhook](#issue-intake-and-the-pipeline),
  when they are on; and every minute, on or not. Both read the same
  commits from GitHub, so one break is reported once.
- **What counts as broken.** A check that passed on the latest earlier
  commit of the branch where it finished, and now fails. A check that was
  failing already, or that never finished there before, does not count.
  Skipped and cancelled checks did not finish. A check is known by its
  name and the GitHub App that reports it, so another App's check of the
  same name is another check. The runs of the Floor's
  [deployment workflow](deployments.md) are left out: GitHub lists them on
  the branch's newest commit, whichever commit they deploy.
- **Re-run once.** A failed GitHub Actions check is re-run once a commit
  before it counts, if you granted the App
  [**Actions: Read and write**](../processes/setting-up-a-floor.md). If it
  then passes, no Notice is raised: both results are in the Activity Feed.
  Without that permission, or for a check from another CI service, the
  first failure counts, and the Notice says "not re-run, so this may be a
  flaky test".
- **Suspects.** What merged or was pushed after the commit each check last
  passed on, up to the one it failed on. Those whose files the check's
  output names come first, then the newest. Each failed check has its own.
- **The Notice.** One action Notice says which checks fail and since what,
  with links to the runs and each Suspect. The wall board says so too.
  Its choices:
  - **Merge the revert**, when there is a single Suspect and AI Office
    opened it. AI Office has a pull request ready that reverts it, by the
    Floor's Git identity. **Only you merge a revert**: the Merge Policy
    never does, on any Floor and with any label. If the change does not
    come out cleanly, the Notice says why and no pull request is left
    behind. There is none for several Suspects, a direct push, or a pull
    request AI Office did not open.
  - **Have the coder fix it** files one issue that links each Suspect and
    quotes what the checks said. It is the next work on that Floor, goes
    through every Stage, and its pull request always waits for you. Once
    it merges, an unmerged revert is closed. The checks' output is
    untrusted: it is redacted, cut to 6,000 characters and quoted as data.
  - **Leave it to me** closes an unmerged revert. Merges stay paused.
- **Merges are paused.** While the branch is broken nothing merges
  automatically on that Floor, whatever its labels say. A pull request the
  gate would have merged is held, with an info Notice giving the reason,
  and goes through the whole gate again once the branch is green. Coding,
  review, QA and docs carry on, and other Floors are not affected. **Approve and
  merge** still merges, with a warning beside it.
- **Green again.** Once every check that broke the branch passes on its
  head, the Notice closes itself. If you remove or rename such a check, it
  never passes again: turn Merge Watch off and on for the Floor.

Every step is in the Activity Feed (`merge_watch.broken`, `.check_rerun`,
`.rerun_finished`, `.merge_held`, `.revert_opened`, `.chosen` and
`.green`). The [Scorecard](ai-gateway.md#the-scorecard) counts a break
only when it is certain.

A green default branch can go on to staging by itself, and to production when
you approve it: see [Deployments](deployments.md).

### The Manager's watchdog

Each Floor's Manager watches its work, every minute, by rules in plain
code (PRD FR-23; `createWatchdog` in `@ai-office/orchestrator`):

- **Stalled work.** Work running with no sign of progress for the stall
  timeout, 20 minutes by default (the Merge Policy's work, which waits on CI and bounds its own
  wait, aside) (since it started, or since the last output, tool call, model
  call, review or push on its issue) is stopped and given to a free Agent
  of its Role (enabled, not paused, with nothing queued or running), or
  queued again for the same Agent when none is free. The third stall of
  an issue's work at a stage hands it to the Owner instead: the work is
  stopped, the issue labelled `needs-human`, and an action Notice says
  why.
- **Repeated failures.** An issue whose work failed (an "Agent blocked"
  Notice, say) and is still open at that stage is queued again, for
  another free Agent of its Role if there is one. After three failures in
  a row it is handed to the Owner the same way. An Agent whose last three
  tasks failed, on more than one issue, is paused (as in the Agent
  editor), with an action Notice; resume it in the Agent editor.
- **Loops near their cap.** When a Review Loop sends an issue back to
  its coder with one round left before the Round Cap, an action Notice
  tells the Owner, who can step in before it ends at `needs-human`.

**Its time limits.** General Settings' **Watchdog** card sets the stall
timeout (5 to 240 minutes; 20 by default) and the sandbox time limit (10
to 480 minutes; 60 by default), kept in `office_settings` (`GET` and `PUT
/api/office/watchdog`; anything outside those bounds is a `400`). Local
Models (Ollama on one GPU, say) are slower than hosted ones, so each AI
Provider may have its own limits (`providers`, such as `{"Ollama":
{"stallTimeoutMinutes": 60, "sandboxTimeLimitMinutes": 240}}`; one left
out is the office's), which win for its Agents. Work is judged by the AI
Provider of the Agent working it (for an Agent on "Any AI Provider", the
one it was given); work held by no Agent has the office's limits. The
watchdog reads the limits at each check, and the sandbox
runner as each sandbox starts, so a change needs no restart. Each change
is a `config.changed` event naming what changed (such as
`watchdog.stallTimeoutMinutes` or `watchdog.providers.Ollama`), never the
values. The third stall still hands an issue to the Owner, whatever the
timeout.

**Its authority.** The Manager may retry, reassign, relabel, pause and
escalate with a Notice; for the Owner's requests in its chat, it may also
file issues and add and let go of Contractors
([ADR 0004](../architectural-decision-record/0004-the-manager-files-issues-for-its-chats-requests.md);
`assertManagerMayForChat`). It may never merge, change repository settings
or raise any cap, and it never changes the repository itself. Every action passes one permission check
(`assertManagerMay`), which refuses anything else with a
`ManagerAuthorityError` and a `manager.action_refused` event. Beneath it,
the Manager's GitHub client (`managerGitHub`) reads, labels issues and
comments, and refuses merges, write tokens and changes to the
repository's labels, branches and pull requests; it moves an issue only
back to `needs-work` or out to `needs-human`, never forward past review;
and it holds no Token Cap service. Its GitHub client still refuses to
create an issue: a chat request's issues are filed through a narrow path
of their own (`managerChatIssues`), which only files an issue labelled
`ai-office` and comments why, as a Grilling Session's are filed.

**Its decision log.** Each decision is a comment on the issue (starting
`<!-- ai-office:manager -->`, redacted) and a `manager.decision` event in
the Activity Feed, naming the action, what led to it, the stage and the
Agents involved. Decisions are kept in `manager_decisions`, each keyed by
the condition it answered (one stalled run, one failure, one round), so
none is taken twice, across restarts too. A comment GitHub refuses never
undoes a decision.

### Status reports

Each Floor's Manager writes a short status report (PRD FR-23;
`createStatusReports` in `@ai-office/orchestrator`), on request and once a
day:

- **In flight:** each issue at a stage, with the Agent working it (and for
  how long), or the Agent its queued work waits for.
- **Blocked:** an issue whose latest work at its stage failed, with nothing
  queued again, and work waiting for an Agent paused in the Agent editor or
  at a Token Cap (a review round, for a paused required reviewer).
- **Needing you:** the Floor's open action Notices, and issues at
  `needs-human`, or at `ready-to-merge` when the Floor's Merge Policy is
  "send to me".
- **Tokens used:** the Floor's tokens today and this month (UTC), as Token
  Caps count them.

It is written in plain code from the work queue, the Notices and the
issues' labels on GitHub (read with the Manager's GitHub client), so it
uses no tokens and no model sees issue text to write it. Without the
GitHub App, or when GitHub cannot be read, it comes from the work queue and
the Notices alone, and says so. Issue titles are redacted before they are
shortened.

- **On request:** type `status` (or `report`, `status report`) in the
  Manager chat. The report is the Manager's answer in the chat. **Check on
  progress** on the [Manager Screen](events-and-chat.md#the-manager-screen)
  shows the same, live, without a message.
- **Daily:** at 09:00 UTC, each Floor's report is posted in its Manager
  chat, answering no message. It is written once a day, across restarts (the
  latest one is read from `manager_chat_messages`), and not at all for a
  Floor with nothing in flight, blocked or needing you and no tokens used
  today.
- **On the Notice Board:** each report is also an info Notice, "Status
  report on web-shop: 3 in flight, 2 blocked, 3 needing you, 1,500 tokens
  today", from the Manager, linking the chat and up to nine of its issues
  (those needing you first).

A status report is not the Floor's
[Status update](web-app.md#the-status-update) (PRD FR-23a), its stand-up
in the meeting room, which is also given every hour while the Floor's
Agents are working (work running on the queue, not at `ready-to-merge`),
saying what each did in the last hour.

### Bottleneck Reports

Each Monday, AI Office writes a report on the week before for each Floor in
use: where its finished issues waited, and what rework cost. It is in Floor
Settings, under **Bottleneck Reports**, and raises an info Notice. If AI
Office was not running on Monday, it writes the report when it next starts.

**What it shows:**

- **Time in each Stage:** how long issues waited and were worked, in all and
  for the middle issue of those that spent time there. Waiting to be merged
  and waiting for you have their own rows.
- **Rework:** issues sent back, the rounds after the first, and their tokens
  and estimated cost.
- **Unknown:** time that no recorded event explains.

Every figure comes from recorded events and Gateway requests. No Model is
asked.

**What it suggests:** at most one change, for where issues waited longest, if
that was at least a quarter of all their time. It needs 5 finished issues.

| Issues waited | It may suggest |
|---|---|
| For work, QA or docs, with the Floor at its concurrency limit | A higher limit |
| For work, QA or docs, mostly issues of a Size an idle Agent does not take | Letting that Agent take the Size |
| For work, QA or docs, otherwise | One more Agent in the Role |
| For you, mostly at the Round Cap | A higher Round Cap |
| For review, to be merged, or for your answer | Nothing: no setting would change it |

**Applying it:** select **Apply**, then confirm. It is refused if the setting
has changed since, or if a newer report is out. **Put back** undoes it.

**Whether it helped:** it takes two full weeks, 10 issues finished before the
change, and 10 that began and finished after it. A report then compares that
wait. A fall of a fifth or more helped, and a rise of a fifth or more made it
worse. After six weeks without enough issues, or if you put it back or changed
it again, the report says that it cannot tell. Nothing new is suggested until
then.

### Progress comments

While an Agent works an issue, AI Office keeps the issue told with one
comment, edited in place (`createProgressComments`; PRD FR-21). It
shows the stage, the Agent with a link to its live view, how many steps
it has taken and the last five (its commands, file changes and output,
from the event bus). To respect GitHub's limits it is edited at most
once a minute, however many steps there are. When the work ends, the
last edit is a summary: the pull request, why the Agent is blocked, or
that AI Office stopped (then pending edits are written at once). The
comment starts with `<!-- ai-office:progress -->`, so later work on
the issue edits the same comment. Everything written is redacted, and a
write GitHub refuses never stops the work.
`RepositoryClient.updateComment(id, body)` does the editing.

On the host, `SANDBOX_WORK_DIR` is where clones are made (by default in
the system's temporary directory), and the Manager chat's per-Floor tool
homes and clones too. AI Office takes it only as its own user's
directory: a symbolic link there, or a directory another user made (the
system's temporary directory is anyone's to write in), is refused, and
the server does not start (pen-testing I2-4). It, and each directory AI
Office makes for its runs, is private to that user (`0700`, made so
whatever the umask, and made so again if it was not), so no other local
user reads a clone beneath it (pen-testing I2-5). Docker bind-mounts them into the sandboxes by the
path AI Office gives it, so it must be the same path for AI Office and
the Docker host. Agents work both in `pnpm dev` and under compose: there
the app image has `git` and the `docker` CLI, starts sandboxes on the
host's Docker through its socket, and mounts `AI_OFFICE_SANDBOX_DIR`
(`~/.ai-office/sandboxes` by default) at the same path inside the app,
made for its `node` user. On Docker Desktop (Windows, macOS) the path must
be one Docker Desktop resolves the same way for both mounts; see
[Agents' sandboxes under compose](running.md#running-ai-office-with-docker-compose).
