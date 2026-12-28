# AI Office

A 3D office in which AI agents work GitHub issues on private repositories, supervised by a single owner, with the owner's AI accounts pooled behind a load balancer.

## People and places

**Owner**:
The single person who uses AI Office and is the human of last resort for every decision. The Owner signs in with any of the Owner's passwords or with an API key that has UI access; however many there are, they all belong to the one Owner.
_Avoid_: User, admin, operator

**Office**:
The whole AI Office installation: every Floor, plus the shared lobby with the office-wide Notice Board.
_Avoid_: Building, workspace

**Floor**:
The part of the Office dedicated to exactly one GitHub repository, with its own Agents, settings and wall board.
_Avoid_: Level, room, project

**Floor Template**:
The starting set-up chosen when a Floor is created, such as Development or Online store: its Roles and how many Agents of each, their instructions, its Skills and its settings. Everything it sets up stays editable afterwards, and nothing depends on it later.
_Avoid_: Floor type, department, preset, category

**Floor Secret**:
A named value the Owner gives a Floor, such as a test database's address, which that Floor's work or QA sandboxes can read. The Owner sets it and it is never shown again; it is meant for test-only credentials, since the Floor's Models will see it.
_Avoid_: Env var, token

**Runner**:
Another machine of the Owner's that runs sandboxes for AI Office, connecting outwards to it.
_Avoid_: Worker node, build host, remote agent

## Workers

**Agent**:
A named, configured worker on one Floor that fills one Role using one AI Model. The Communications Agent is the one exception: it belongs to no Floor.
_Avoid_: Worker, bot, employee

**Role**:
The job an Agent does, such as coder, copywriter or merchandiser: a name, instructions and Skills, belonging to one Stage. Floor Templates bring their own Roles; the manager and communications Roles are built in; a Contractor's Role is a one-off, written by the Manager for one task. A Floor may have several Agents with the same Role.
_Avoid_: Type, job, position

**Stage**:
One of the four steps every issue passes through on a Floor, each with its own label: work (change the repository in a sandbox), review (give a verdict), QA (check the result) and docs (document it). Every Role except manager and communications belongs to exactly one Stage.
_Avoid_: Step, phase, status

**Manager**:
The Agent on each Floor that triages, plans and dispatches work, turns the Owner's chat requests into Batches worked by Agents and Contractors, and escalates to the Owner. It never does the work itself, never merges, and is never the Owner.
_Avoid_: Supervisor, lead, director

**Contractor**:
An Agent a Manager adds to its Floor, at its own desk, for one Batch: in a one-off Role the Manager writes for its task and named after it, it either changes the repository in the work Stage or researches without changing anything. It leaves once no running Batch needs it, unless the Owner keeps it on the team.
_Avoid_: Temp, freelancer, helper, sub-agent

**Avatar**:
How an Agent looks in the Office (presentation, hair, skin tone, outfit), changed in the Avatar Editor. It never affects how the Agent works.
_Avoid_: Sex, character, skin

**Seasonal event**:
A few weeks a year (Christmas, Halloween, Easter, New Year) when the Office dresses up: decorations in the lobby and on every Floor, extras such as Christmas trees, lights and tinsel, Halloween's decorations and pumpkins, Easter eggs, costumes, party hats, nibbles and party food, and its Actors. Each is on or off, with its dates and its Actors' lines, in General Settings.
_Avoid_: Holiday mode, theme (a Floor's theme is something else)

**Actor**:
A Seasonal event's visitor (Santa, the Elf and the Grinch, Halloween's frights, the Easter Bunny, New Year's drunks) who now and then, or when the Owner calls one, steps out of the lift, goes round the Office a different way each time, saying one of its lines at each stop and having a go at what there is to play, and leaves. Only one is out at a time. It is not an Agent and does no work.
_Avoid_: NPC, mascot, guest

**Avatar Editor**:
The panel where the Owner changes one Agent's Avatar with a live 3D preview.
_Avoid_: Character creator, customiser

## AI

**AI Provider**:
A family of AI models an Agent can use, such as Claude, ChatGPT, Grok or Gemini, each with an Owner-chosen default Model.
_Avoid_: AI, LLM, vendor, xAI (as a separate entry from Grok)

**Model**:
A specific model from an AI Provider. An Agent uses its AI Provider's default Model unless it overrides it.
_Avoid_: Engine, version

**AI Account**:
One of the Owner's credentials with an AI Provider (a subscription login or an API key), pooled and load-balanced across every Agent.
_Avoid_: Key, login, seat

**AI Gateway**:
The part of AI Office through which every Agent's model call passes, choosing which AI Account serves it and enforcing Token Caps.
_Avoid_: Proxy, load balancer, router

**Gateway Key**:
A credential issued by the AI Gateway to one Agent (or to one of the Owner's own tools) to identify the caller. It is never an AI Account credential.
_Avoid_: API key, token

**MCP Server**:
An outside service, such as Slack or Gmail, whose tools the Owner lets chosen Agents and Gateway Keys use through the AI Gateway, all acting as the one account the Owner signed in with. It is hosted elsewhere, never run by AI Office.
_Avoid_: Connection (the Communications Agent's), MCP connection

**MCP Catalogue**:
The services AI Office knows how to connect to, each with its address, one category and the steps to sign in. A service in it is not an MCP Server until the Owner adds it.
_Avoid_: Gallery, marketplace, directory

**Browser access**:
Whether one of the Owner's own tools' Gateway Keys may be used from a web page in a browser: off (the default), from the exact origins the Owner lists, or from any origin. Never with cookies (ADR 0013).
_Avoid_: CORS, allowed origins, browser mode

**Decision Model**:
An optional fast model (Jev) used only by Managers and safety checks for quick judgements. It is never an Agent's AI Provider.
_Avoid_: Classifier, judge

## Work

**Size**:
How big an issue's change is (small, medium or large), judged when the issue is triaged. Each Agent takes issues of the Sizes the Owner chose for it.
_Avoid_: Complexity, effort, estimate, points

**Work State**:
Where an issue stands for the Owner: Working now, Needs you, Waiting, Not started or Closed. It has exactly one, whatever its Stage.
_Avoid_: Status, stage, column

**Assigned Agent**:
The Agent the Owner chose for an issue, which keeps its work even when another is free. An Agent the Manager gave work to is not one.
_Avoid_: Assignee, owner of the issue

**Batch**:
The set of issues a Manager works as one: those the Owner hands it in one command, such as "complete issues 1 to 5", or those one Goal names or has the Manager file.
_Avoid_: Sprint, job, run, task list

**Goal**:
A chat request or `/goal`: what the Owner asks for in their own words, which stands as the Plan's approval.
_Avoid_: Objective, mission

**Recurring Goal**:
A Goal the Owner saves on a Floor with a schedule, which the Manager works each time it comes round. Unlike a Goal typed in the chat, it does not stand as the Plan's approval: its Plan waits for the Owner.
_Avoid_: Scheduled task, cron job, routine

**One-pull-request Batch**:
A Batch the Owner hands over "in one PR", by command or in a Goal's words: its issues are worked one at a time, in the Plan's order, on one shared branch, and merge together in one pull request that closes them all.
_Avoid_: Combined PR, mega-PR, stacked PRs

**Joint Batch**:
One Goal worked across two or three Floors: an ordinary Batch on each, linked by one combined Plan with dependencies between them. The Floor where the Goal is typed leads.
_Avoid_: Cross-repository Batch, multi-Floor Batch, epic

**Campaign**:
One large change made as many small pull requests, one after another, following a sample the Owner approved. A Batch plans a set of issues at once; a Campaign makes its own as each merges.
_Avoid_: Migration, epic, codemod

**Place**:
A file that a Campaign's search pattern finds, and so has still to be changed.
_Avoid_: Occurrence, hit

**Plan**:
The Manager's proposal for a Batch (order, dependencies, assignments), shown on the Floor's whiteboard.
_Avoid_: Roadmap, schedule

**Forecast**:
The range of working time and tokens a Plan will probably take, worked out from past issues of the same Sizes and updated as its Batch runs.
_Avoid_: Estimate, ETA, deadline

**Kickoff**:
The meeting-room step where the Manager presents a Plan and each assigned Agent acknowledges it once.
_Avoid_: Meeting, standup, briefing

**Plan Check**:
The Floor's reviewer Agents checking a Manager's Plan before its Kickoff, for a Batch of three or more issues or one with a large issue: its order, dependencies, gaps and whether a smaller Plan would do. The Manager revises once and the findings stay beside the Plan. It never adds a wait for the Owner.
_Avoid_: Plan review (the review Stage is something else), plan audit

**Wrap-up**:
The closing meeting-room step that presents a Batch's results.
_Avoid_: Retro, meeting, debrief

**Status update**:
A Floor's daily stand-up in the meeting room, where each Agent says what it did on the last working day and plans today; while its Agents work, one is also given each hour, saying what each did in the last hour.
_Avoid_: Standup, daily, check-in

**Handoff**:
The passing of an issue or pull request from one Agent to the next, shown as the Agent walking a ticket to the next desk.
_Avoid_: Transfer, delegation

**Owner Comment**:
A comment the Owner writes on a Floor's issue or pull request on GitHub, starting with `@ai-office`, which steers the work in flight: it answers triage's questions or sends the work back to the coder. Any other comment, the Owner's included, is ignored by Agents.
_Avoid_: Mention, command

**Send back**:
The Owner returning work to the coder with a note, by an Owner Comment or from AI Office, whether it is in review, QA, docs or `needs-human`. A round the Owner sends back counts toward no Round Cap.
_Avoid_: Reject, bounce

**Correction**:
A change to an Agent's work or Plan that the Owner asked for, or that a reviewer blocked on and the coder made. Ones that repeat become proposed Guidelines.
_Avoid_: Feedback, lesson, mistake

**Visual Evidence**:
Screenshots of the screens a pull request changes, before and after, taken by QA and kept in AI Office for the Owner's approval.
_Avoid_: Visual test

**Preview**:
A pull request's branch running for the Owner to use in their browser, at an address of its own, until it is idle or the pull request closes.
_Avoid_: Deployment, demo

**Exploratory QA**:
The QA Agent using a pull request's app, in a container like a Preview's, as a careless or hostile person would. What breaks twice waits for the Owner and blocks nothing.
_Avoid_: Monkey test, fuzzing, pen test

**Skill**:
A named, reusable set of instructions an Agent can follow, run by the Owner with `/skill-name` or chosen by the Manager.
_Avoid_: Command, macro, plugin, prompt

**Built-in Skill**:
A Skill AI Office brings to every Floor, such as `/grilling` or `/pr`: some start a Grilling Session, the rest load their instructions into the Manager chat. Most are adapted from Matt Pocock's skills.
_Avoid_: System skill, default skill

**Skill Proposal**:
A new or changed repository Skill that the Manager suggests because Agents did the same steps successfully on several issues. No Agent gets it until the Owner approves it.
_Avoid_: Learned skill, suggestion

**Sweep**:
A Built-in Skill that audits a Floor's repository for one kind of upkeep, such as low-value tests, code health, CI or code worth sharing, and files what it finds as issues that no Agent works until the Owner hands them over.
_Avoid_: Audit, scan, health check

**Verification Skill**:
A repository's own Skill that says how to start and drive its app, which QA Agents follow in place of their general instructions when the repository has one.
_Avoid_: Control skill, test harness

**Grilling Session**:
A Manager conversation, started with `/grilling` or another Built-in Skill that starts one, that interviews the Owner in rounds of questions with recommended answers until they share an understanding, then produces documents, GitHub issues or both.
_Avoid_: Interview, Q&A, discovery session

**Guideline**:
One of the Owner's written rules for a Floor's repository, which Agents follow only as the Owner approved it, and only for the work it applies to.
_Avoid_: Steering, rule, instructions file, convention

**Spec**:
A feature's requirements, design and tasks, agreed with the Owner one step at a time in a Grilling Session, whose tasks become the issues of one Batch.
_Avoid_: PRD, specification, design doc

**Acceptance Criterion**:
One numbered, testable statement in a Spec's requirements of what the system shall do in a given situation, which the issues cite, the reviewers check and QA tests.
_Avoid_: AC, requirement, check

**Hook**:
An Owner's rule on a Floor that has an Agent run a Skill when a chosen event happens. Not a git hook.
_Avoid_: Trigger, automation, webhook

**Security Alert**:
A flaw GitHub reports on a Floor's repository, in a dependency or in its code. AI Office files an issue for it, which waits for the Owner.
_Avoid_: Vulnerability, advisory, Notice

**Dependency Upkeep**:
A Floor's weekly pull request of tested dependency upgrades, which only the Owner merges.
_Avoid_: Dependabot, bump

**Request Inbox**:
Where the issues other people opened on a Floor's repository wait for the Owner, unseen by Agents.
_Avoid_: Backlog, triage queue, Notice Board

**Adopt**:
The Owner taking up an issue from the Request Inbox by writing it in their own words. A new issue holds those words, and only they reach Agents.
_Avoid_: Accept, convert

**Manager Screen**:
The one screen where the Owner works with a Floor's Manager: what needs them, the Starting Choices and the conversation, which is the Manager chat.
_Avoid_: Manager page, chat page

**Starting Choice**:
One of the few things the Manager Screen offers to do, in plain words, such as "Work on existing issues". It asks a few questions and shows a summary before anything starts.
_Avoid_: Wizard, quick action

**Next Step**:
A button on a Manager's message for what the Owner can do about it, chosen by AI Office from the state of the work and never by a Model.
_Avoid_: Suggestion, chip, quick reply

**Open Decision**:
Something on a Floor that waits for the Owner: an action Notice, a Plan awaiting approval, a Grilling round awaiting answers or an issue waiting for a reply. Each is listed once, whatever else shows it.
_Avoid_: Task, to-do, Decision (what a Grilling Session settles)

**New Product**:
A product being started from an idea, from a repository the Owner creates to a Floor that can take its first issue. It can be stopped and carried on.
_Avoid_: Project, bootstrap, onboarding

**Scaffold**:
The fixed files AI Office proposes for a New Product of one kind: a first page or endpoint with its test, a linter and CI. The Owner merges them.
_Avoid_: Boilerplate, starter, Floor Template (what sets up a Floor)

**Direct chat**:
The Owner's one-to-one conversation with one of a Floor's Agents, opened from its card, with no commands or Skills; the Manager's is the Manager chat.
_Avoid_: DM, agent chat window

**Terminal**:
The page where the Owner chats with the AI itself, outside any Floor, asking an AI Provider's default Model.
_Avoid_: AI console, playground

**Context Usage**:
How full an Agent's working context is: the share of its Model's context window its latest model call used.
_Avoid_: Context percent, memory usage, token usage

**Brief Output**:
What an Agent reads of a long run of the Floor's own commands: its errors, start and end, chosen by fixed rules. The whole output is kept in a file in the sandbox.
_Avoid_: Summary, truncated output, log

**Fresh Start**:
Ending an Agent's session and beginning a new one on the same work, carrying only a structured summary the Agent wrote for itself.
_Avoid_: Reset, clear, restart

## Attention

**Notice**:
An item on a Notice Board that the Owner should see or act on, such as a PR opened, a PR awaiting approval, a blocked Agent or a reached Token Cap. It stays until dismissed or acted on.
_Avoid_: Alert, notification, message

**Notice Board**:
Where Notices are shown: the lobby board shows every Floor's Notices; each Floor's wall board shows its own.
_Avoid_: Inbox, alerts panel

**Communications Agent**:
The one office-wide Agent, at the lobby reception desk, that tells the Owner outside AI Office when work is complete or a Notice arrives, through Connections. It has no sandbox and no repository access.
_Avoid_: Notifier, messenger, bot

**Connection**:
An outbound integration the Owner sets up for the Communications Agent. It is either a notification channel (Slack, email, webhook, phone push) or a publishing destination (Confluence, Notion, Google Sheets, Docs, Slides, Drive or Calendar). Connections never act on anything sent back, except from a Linked Chat or on a call AI Office placed. A service whose tools Agents use is an MCP Server.
_Avoid_: Integration, channel, plugin

**Linked Chat**:
The Owner's private chat with their own Telegram bot, tied to one account by a code made while signed in. The Owner can ask for status or work there and give Outside Answers.
_Avoid_: Channel, pairing, bot

**Outside Answer**:
The Owner's answer to a waiting question, given in the Linked Chat or on a call AI Office placed. It counts as if given in AI Office, and is never an approval.
_Avoid_: Remote approval, reply

**Phone PIN**:
The six digits the Owner enters on a call from AI Office before it says anything about the work. It is not an Owner password and signs in to nothing.
_Avoid_: Passcode, password

**Digest**:
A periodic summary that a Connection sends of what happened since the last one, instead of or as well as individual messages.
_Avoid_: Report, newsletter, roundup

**Put back**:
The Owner returning a setting to an earlier value from its entry in the Activity Feed.
_Avoid_: Undo, revert (a pull request's), rollback

**Office Search**:
The one search box for issues, chats, Plans, Notices, Guidelines and settings on every Floor.
_Avoid_: Command palette, global search, finder

**Activity Feed**:
The complete, read-only record of everything that happens in the Office, filterable by Floor, Agent and issue.
_Avoid_: Log, history, timeline

## Limits and review

**Token Cap**:
A limit on tokens an Agent may use in a period, set office-wide by default and overridable per Floor, per Agent and per issue.
_Avoid_: Budget, quota, spend limit

**Spend Cap**:
A daily or monthly limit in money on requests to AI Accounts billed by use, for the Office or one Floor. Subscriptions never count.
_Avoid_: Budget, billing limit

**Paid Feature**:
An optional feature that can cost money, such as Texts or Dictation, with its own switch, off at first, and its own monthly limit.
_Avoid_: Add-on, premium feature

**Headroom Check**:
The check, before an issue's first work starts, that its Token Caps can probably finish it and an AI Account is available to serve it.
_Avoid_: Capacity check, pre-flight

**Work Hours**:
The hours in which a Floor's Agents may start work. A Stage already running finishes.
_Avoid_: Quiet hours (a Connection's), shift, schedule

**Review Loop**:
The repeated cycle of reviewer Agents reviewing a pull request and the coder Agent fixing blocking comments, until all reviewers approve or the Round Cap is reached.
_Avoid_: Review cycle, ping-pong

**Proof**:
What a blocking review comment carries to show it is right: a failing test or command with the result it expects, run on a throwaway copy of the coder's work, or a citation of an approved Guideline or an Acceptance Criterion. Required only on Floors with Proofs required turned on.
_Avoid_: Evidence, repro

**Unproven comment**:
A blocking review comment whose Proof is missing, didn't show the failure it claims, or couldn't run. It stays on the pull request, marked as unproven, but does not send it back to the coder.
_Avoid_: Soft comment, nit, advisory

**Dependent Code**:
Lines elsewhere in the repository that use a name a pull request changes or removes, shown to its reviewers so they can judge what the change may break. Found with the Code Map for TypeScript and JavaScript, and otherwise by matching text, so a line may use another thing of the same name.
_Avoid_: Callers, usages, impact, blast radius

**Code Map**:
An index of a repository's symbols, what uses them and when they last changed, built by parsing its code. It is made without a Model and never leaves AI Office.
_Avoid_: Call graph, index, knowledge graph

**Round Cap**:
The maximum number of rounds a Review Loop may run before the pull request is handed to the Owner: set per Floor, from 1 to 100, 10 by default.
_Avoid_: Iteration limit, max retries

**Stall detection**:
A Floor setting, on by default, that notices when a Review Loop stops converging before the Round Cap: its blocking comments mostly repeat the previous round's, or the fix barely changed the diff. The first stall gives the Loop a Premise Round; a second hands it to the Owner. Off, every round below the Round Cap goes back to the coder; the other caps, conflicts between Roles and Token Caps still escalate.
_Avoid_: Loop detection, early stop

**Premise Round**:
The one round of a Review Loop, after it first stalls, in which the coder writes down the assumption its failed fixes shared and tests it directly before fixing again or answering the reviewer. Only a second stall hands the pull request to the Owner. It counts toward the Round Cap.
_Avoid_: Retry, reset round

**Merge Watch**:
AI Office following a Floor's default branch after each change to it. When a check that passed before now fails, the branch is broken: automatic merges pause and the Owner is told.
_Avoid_: Post-merge check, build monitor

**Suspect**:
A merge or push that may have broken a default branch, because it came after the last commit on which the failed check passed.
_Avoid_: Culprit, offender

**Merge Policy**:
A Floor's rule for what happens when a pull request passes its Review Loop: merge automatically, merge automatically up to a Risk Score the Owner chose, or send it to the Owner via a Notice. Overridable per issue.
_Avoid_: Auto-merge setting, approval mode

**Risk Score**:
How much care a pull request deserves before it merges: Low, Medium or High, worked out by fixed rules, with its reasons. It can hold back an automatic merge, and never lifts another hold.
_Avoid_: Risk rating, confidence, severity

**Test Strength**:
The share of Planted Breaks in a pull request's changed lines that its tests noticed.
_Avoid_: Coverage, mutation score

**Planted Break**:
A small fault put into a throwaway copy of a pull request's code, to see whether a test notices it.
_Avoid_: Mutant, Known Bug (a real one), injected bug

**Regression Budget**:
How much larger, slower or less accessible than the default branch a pull request may make a Floor's product before QA sends it back.
_Avoid_: Performance budget, size budget, benchmark

**Flaky Test**:
A test that both passed and failed on the same commit.
_Avoid_: Unreliable check, intermittent failure

**Quarantine**:
A time, approved by the Owner, in which a Flaky Test's failure alone blocks no merge. It ends by itself, and an issue to fix the test is filed as it starts.
_Avoid_: Skipped test, muted test, allowlist

**Owner-only Path**:
A file path, set by the Owner for a Floor, that keeps any pull request changing it from being merged automatically, whatever the Merge Policy. A pull request changing more lines than the Floor's limit is held back the same way.
_Avoid_: Protected path, sensitive file, CODEOWNERS

**Scorecard**:
How the work of each Agent, Role and Model has turned out: issues merged, rounds needed, failures, stalls, hand-offs to the Owner and what each merged issue cost. Work counts toward the Model that actually served it.
_Avoid_: Leaderboard, performance, stats

**Release**:
A version of a Floor's repository that AI Office tags and publishes on GitHub once the Owner approves the version and notes it proposed.
_Avoid_: Deploy, publish, ship

**Deployment**:
One run of a repository's own workflow that puts one commit in one Environment, started by AI Office. It is not a Stage.
_Avoid_: Release (a published version), rollout

**Environment**:
Where a Floor's product is deployed: staging, or production, which always waits for the Owner.
_Avoid_: Stage (one of the four steps), deploy target

**Production Error**:
A fault people met in a Floor's live product, read from its error tracker. AI Office files an issue for it, which waits for the Owner.
_Avoid_: Incident, Notice, Security Alert

**Staged Rollout**:
Widening a change behind a flag step by step, in a flag service the Owner already uses. AI Office suggests each step with the errors since the last, and the Owner approves it.
_Avoid_: Canary, experiment, Deployment

**Outcome Check**:
Looking, on a set date after a Spec's work is live, at whether the one measure it named reached its target: met, missed or can't tell. It never says what caused it.
_Avoid_: KPI, goal, success metric

**Known Bug**:
A bug a past pull request is known to have had when it was reviewed, kept with its file and line so that reviewer Models can be tried on it.
_Avoid_: Seeded bug, benchmark, golden bug

**Reviewer Trial**:
Running reviewer Models over the same past pull requests, to compare which Known Bugs each catches, what it wrongly blocks and what it costs. It changes nothing on GitHub.
_Avoid_: Benchmark, eval, test run

**Coder Trial**:
Running two or three Set-ups of a coder on the same finished issues, scored by tests the Agent cannot reach, to compare what each solves and costs. It changes nothing on GitHub.
_Avoid_: Benchmark, eval, replay

**Set-up**:
The Model, instructions and Skills a Coder Trial gives a coder. One is always the live Agent's.
_Avoid_: Trial arm, contender

**Model Recommendation**:
AI Office's suggestion that a cheaper Model does an Agent's work of one Size well enough, from the Scorecard. Nothing changes until the Owner approves it.
_Avoid_: Auto-tuning, optimisation, routing

**Bottleneck Report**:
A Floor's weekly account of where its issues waited, what rework cost, and at most one suggested change to a setting.
_Avoid_: Retrospective, velocity

**Competing Attempts**:
Two or three Models each making a first attempt at the same issue, of which tests and one reviewer pick the best. Only that one becomes a pull request.
_Avoid_: Race, tournament, ensemble

## Safekeeping

**Passkey**:
A credential on the Owner's phone, computer or security key that signs the Owner in without a password or a code. It works only at the address it was made for.
_Avoid_: Fingerprint, WebAuthn key, security key (one place a Passkey may live)

**Backup**:
An encrypted copy of AI Office's whole database, made daily, kept where the Owner chooses, and shown to restore.
_Avoid_: Dump, export (a configuration export is something else)

**Doctor**:
The command that checks an AI Office installation and says how to fix what is wrong. It repairs nothing.
_Avoid_: Health check (the server has one of its own), diagnostics
