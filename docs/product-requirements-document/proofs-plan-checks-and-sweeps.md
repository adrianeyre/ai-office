# PRD: Proofs, Plan Checks and Sweeps

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: both releases, issues #75 to #83 (2026-12-14) |
| **Label** | `prd:proofs-plan-checks-and-sweeps` |
| **Date** | 2026-12-11 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Proof, Unproven comment, Premise Round, Plan Check, Sweep, Verification Skill |
| **Decisions** | [ADR 0021](../architectural-decision-record/0021-blocking-review-comments-need-a-proof-run-in-the-coders-sandbox.md) (Proofs) |

## 1. Summary

AI Office's Review Loop, Plans and QA get stricter, and its Built-in Skills get more useful. Each addition is useful on its own:

1. **Writing Skills.** `/unslop` cuts the tell-tale habits of machine-written prose. `/technical-writing` is a standard for docs, pull request bodies and commit messages. The docs Stage and the writer Roles use both.
2. **Sweeps.** `/test-audit`, `/code-health`, `/ci-audit` and `/shared-code` audit a repository for one kind of upkeep each. They file what they find as issues that wait for the Owner, and each can be saved as a Recurring Goal.
3. **The Verification Skill.** `/verification-skill` has a coder write the repository's own `verify` Skill, which says how to start and drive the app. QA Agents follow it.
4. **Proofs.** On Floors with **Proofs required** turned on, a blocking review comment must carry a Proof: a failing test or command, run on a throwaway copy of the coder's work, or a citation of an approved Guideline or an Acceptance Criterion. A blocking comment without a Proof that holds up is posted as an Unproven comment and doesn't block.
5. **Premise Rounds.** When stall detection fires for the first time in a Review Loop, the coder gets one Premise Round to test the assumption its failed fixes shared. Only a second stall goes to the Owner.
6. **Plan Checks.** Before the Kickoff of a Batch of three or more issues, or one with a large issue, the Floor's reviewer Agents check the Manager's Plan. The Manager revises it once.
7. **Scorecard counts.** The Scorecard counts Unproven comments, Premise Rounds and accepted Plan Check findings.

They ship in two releases: the Skills (1 to 3), then the changes to how work runs (4 to 7).

## 2. Problem

- **A blocking comment can be opinion.** A reviewer reads only the diff (it has no sandbox), so a blocking comment can claim a bug that isn't there. The coder still has to answer it, so the round is spent and the Review Loop drifts towards its Round Cap. Stall detection notices the drift but can only hand the pull request to the Owner.
- **A stall goes straight to the Owner.** Two rounds in which the coder's fixes keep failing in the same way usually share a wrong assumption. Nothing asks the coder to find and test that assumption before the Owner is interrupted.
- **Plans aren't checked.** The Manager's Plan for a large Batch, with its order, dependencies and assignments, reaches Kickoff unchecked. A chat Goal's Plan needs no approval, so nobody reads it before the work starts.
- **QA guesses how to drive the app.** The QA Role's instructions say "if the repository has a web UI, start it and exercise the change". Every QA Agent works out afresh how to install, seed, sign in and start this particular app, and some get it wrong.
- **Upkeep needs asking for.** Finding low-value tests, slow CI or code worth sharing has to be described from scratch each time. A Recurring Goal can repeat it, but its words are the Owner's to write well.
- **Agents' prose reads as machine-written.** Docs, pull request bodies and changelogs written by Agents carry the usual tells: filler, inflated words, hedging and lists of three.

## 3. Goals

1. A blocking review comment sends a pull request back to the coder only when it is shown to be right.
2. A stalled Review Loop tries the cheapest self-correction once before it reaches the Owner.
3. A large Batch's Plan is checked by Agents other than the Manager before any work starts, without adding a wait for the Owner.
4. QA drives each repository's app the way the repository says to.
5. The Owner can start, or schedule, a well-defined repository audit with one command, and gets a backlog of issues rather than unasked-for changes.
6. Prose written by Agents reads as if a careful person wrote it.

## 4. Non-goals

- **Sandboxes for reviewers.** Proofs run in the coder's sandbox (ADR 0021).
- **Proofs on content Floors.** Copy, merchandising and similar work can't be shown by a run. Proofs required stays off for these Floors unless the Owner turns it on.
- **Automatic fixes from Sweeps.** A Sweep files issues; nothing works them until the Owner hands them over.
- **A widened scope from Plan Checks.** A Plan Check asks whether a smaller Plan would do, and never whether to do more. The Goal is the Owner's.
- **Several attempts at one issue.** Each issue is still worked once per round, by one Agent.
- **Comment-free code.** Whether a repository wants code comments is a Guideline for the Owner to write, not a Built-in Skill.

## 5. Key scenarios

1. **An imagined bug.** A reviewer marks "`total()` double-counts discounts" as blocking, with the Proof `pnpm vitest run src/cart.test.ts -t "discount"` and the expected text `expected 90, received 80`. On a throwaway copy of the coder's work the test passes. The comment is posted as "Unproven: the Proof didn't show the failure". The other reviewer approves, so the Review Loop ends.
2. **A real bug.** Another reviewer's Proof adds a test that fails with the expected text. The comment blocks. The coder sees the Proof and its output, adopts the test as its regression test, and fixes the bug.
3. **A broken sandbox.** Every Proof in a round times out while installing dependencies. Every blocking comment is posted as "Unproven: the Proof couldn't run". The Owner gets an action Notice, "Proofs couldn't run on web-shop PR #12: check the sandbox".
4. **A stall, then a premise.** Round 3 repeats round 2's blocking comment about a race. The coder gets a Premise Round. It writes "My fixes assumed `save()` is called once per request", tests that with a logging probe, finds two calls, and fixes the caller. Round 4 approves. The Owner was never asked.
5. **A Plan Check.** The Owner types "complete issues 10 to 14". Before Kickoff, the two reviewers find that #13 depends on #11 but is ordered before it. The Manager reorders the Plan and declines a second finding, giving its reason. The whiteboard shows both findings and what the Manager did.
6. **A weekly Sweep.** The Owner adds `/test-audit` from the Recurring Goals card, every Monday at 09:00. On Monday it files three issues labelled `sweep:test-audit`, skipping one it filed before that is still open. No Agent starts any of them.
7. **Teaching QA the app.** The Owner runs `/verification-skill`. A coder opens a pull request adding `.agents/skills/verify/SKILL.md`, which covers `docker compose up db`, `pnpm seed`, signing in with the test account from `E2E_USER`, and the three main flows. The Owner merges it. The next QA Agent follows it, and its report says so.

## 6. Functional requirements

### 6.1 Writing Skills (first release)

- **FR-142 (`/unslop`):** a Built-in Skill that loads instructions for rewriting prose without the tell-tale habits of machine-written text. These include filler openings and closings, inflated or promotional words, needless hedging, reflexive lists of three, em-dash chains, and restating the question. The facts and the author's meaning stay unchanged.
- **FR-143 (`/technical-writing`):** a Built-in Skill that loads a writing standard for docs, READMEs, pull request bodies and commit messages. It covers choosing the kind of document (tutorial, how-to, reference or explanation), short active sentences, one instruction per step, consistent terms (the Floor's glossary where there is one) and plain English for readers whose first language isn't English.
- **FR-144 (who uses them):** the docs Stage's prompt tells its Agents to follow `/technical-writing` and then check their text with `/unslop`. The writer Roles in the built-in Floor Templates (technical writer, writer, editor, copywriter) list both in their Skills. Both appear in the Available Skills list as built in. Both are AI Office's own Skills, written for it.

### 6.2 Sweeps (first release)

- **FR-145 (the four Sweeps):** each is a Built-in Skill that audits the Floor's repository for one kind of upkeep:
  - `/test-audit`: tests that check nothing a user could observe, duplicate tests, and the test-only code they keep alive.
  - `/code-health`: the repository's own checks (types, lint, dead code, dependency age) where it has them, read into a short list of the worst problems.
  - `/ci-audit`: the GitHub Actions workflows and their recent run times, as the GitHub App can read them. It looks for the slowest path, missing caches, jobs that could run in parallel and runners that cost more than they need to.
  - `/shared-code`: code repeated across the repository that is worth one shared function or module, and only where the sharing makes the code simpler.
- **FR-146 (a run):** the Manager works a Sweep in its read-only sandbox, or with one research Contractor as a Recurring Goal may (FR-138). It files at most 10 issues per run, each saying what it found, where, why it matters and the smallest fix. Each is labelled `sweep:<name>` (intake creates the four labels) and none is put in a Batch. Nothing works them until the Owner hands them over.
- **FR-147 (no duplicates):** the Manager is given the open issues carrying the same `sweep:` label, and told not to file them again. Plain code refuses an issue whose title matches one of them, as for Recurring Goals (FR-139).
- **FR-148 (scheduled):** the Recurring Goals card offers **Add a Sweep**, which makes a Recurring Goal that runs the chosen Sweep weekly, at a time the Owner can change. A Recurring Goal that runs a Sweep files issues and proposes no Plan (unlike FR-137), so nothing waits for approval.

### 6.3 The Verification Skill (first release)

- **FR-149 (`/verification-skill`):** a Built-in Skill. The Manager files one issue, "Add a Verification Skill", and works it as a Batch with a coder Agent. The coder writes `.agents/skills/verify/SKILL.md`, and any scripts it needs beside it. It must cover:
  - how to install, set up and seed the app;
  - how to start and stop it;
  - how to sign in, naming the environment variables that hold test credentials, never their values;
  - how to drive the main flows a user would;
  - what to look at to tell that a flow worked.

  The coder runs each step it writes in its sandbox. A step that doesn't work there is marked as such in the Skill.
- **FR-150 (QA follows it):** when a Floor's repository has a repository Skill named `verify`, the QA Stage's prompt tells QA Agents to follow it in place of their general steps for starting and driving the app. The QA report says the Verification Skill was followed, and lists any step that didn't work. An office Skill named `verify` doesn't count, so the Verification Skill is always the repository's own.
- **FR-151 (merged by the Owner):** the pull request changes `.agents/skills/`, so it is never merged automatically, whatever the Merge Policy. Running `/verification-skill` on a repository that already has one updates the existing Skill to match the app as it is now.

### 6.4 Proofs (second release)

- **FR-152 (Proofs required):** a Floor setting in the Review Loop card, next to stall detection, and included in configuration export.
  - **New Floors:** it is on for Floors made from the Development, Mobile app, Infrastructure, Design system and Data and analytics templates, and off for the others.
  - **Existing Floors:** they start with it off.
  - **Floor Templates:** an Owner-made template says which way it starts.
- **FR-153 (what a Proof is):** with Proofs required on, each blocking comment in a reviewer's verdict carries exactly one Proof, of one of these kinds:
  - **Command:** a shell command, and the text its output must contain to show the failure.
  - **Test:** a test file's path and content to add, the command that runs it, and the text its output must contain.
  - **Citation:** the name of a Guideline the review was given (FR-105), or an Acceptance Criterion's number from the issue's Spec, quoted with the part of the diff that breaks it.

  The reviewer's prompt explains the three kinds, and says that a concern it can't prove belongs in a non-blocking comment.
- **FR-154 (where Proofs run):** after every reviewer in a round has given its verdict, AI Office runs the round's Command and Test Proofs in the coder's sandbox. They run on a throwaway copy of the pull request's head, which is deleted afterwards. Nothing is committed or pushed. Each Proof runs for at most 5 minutes, and a round's Proofs for at most 15. The sandbox's network rules are unchanged.
- **FR-155 (when a Proof holds):**
  - A Command or Test Proof holds when its output contains the expected text.
  - It **couldn't run** when it times out, when the command isn't found, or when the sandbox can't make the copy.
  - Otherwise it doesn't hold.
  - A Citation holds when the Guideline or Acceptance Criterion it names exists for this pull request. A Citation naming something that doesn't exist doesn't hold.

  These are plain rules, with no model judging them.
- **FR-156 (Unproven comments):** a blocking comment with no Proof, or whose Proof doesn't hold or couldn't run, is posted on the pull request as non-blocking. It is marked "Unproven" with the reason (missing, didn't show the failure, or couldn't run) and the Proof's output. It doesn't send the pull request back to the coder. For the Review Loop, a reviewer whose blocking comments are all Unproven has approved.
- **FR-157 (the coder sees the Proofs):** the next round's Handoff gives the coder each blocking comment with its Proof and output. A Test Proof's test is offered for the coder to add as its regression test. Whether to add it is the coder's choice.
- **FR-158 (a broken sandbox):** when every Command and Test Proof in a round couldn't run, the Owner gets an action Notice, "Proofs couldn't run on web-shop PR #12: check the sandbox". The round's comments stay Unproven. A round with only Citations raises no such Notice.
- **FR-159 (visible):** each Proof's run is an event in the Activity Feed (`review.proof_held`, `review.proof_failed`, `review.proof_could_not_run`), with its command and the first 4,000 characters of its output. Output that looks like a credential (`looksLikeSecret`) is masked.

### 6.5 Premise Rounds (second release)

- **FR-160 (when):** with stall detection on, the first stall in a Review Loop (FR-28) doesn't escalate. Instead the next round is a Premise Round. A second stall in the same Review Loop escalates as stall detection does today. With stall detection off there is no Premise Round.
- **FR-161 (what the coder does):** the Premise Round's prompt tells the coder to:
  - write down, in one sentence, the assumption its fixes in the stalled rounds shared;
  - test that assumption directly in its sandbox, with a probe, a test or a log, rather than with another fix;
  - fix the code from what it found, or, when the test shows the reviewer is wrong, say so with the output.

  The Handoff to the reviewers carries the premise, the command that tested it and its output.
- **FR-162 (caps):** a Premise Round counts toward the Round Cap and the overall cap. A Review Loop that reaches its Round Cap in a Premise Round escalates as reaching the cap does. Token Caps apply as to any round.
- **FR-163 (told):** the Notice that a second stall raises says that a Premise Round was tried, and quotes its premise. The Premise Round is an event (`review.premise_round`) in the Activity Feed, and is shown on the pull request's timeline.

### 6.6 Plan Checks (second release)

- **FR-164 (when):** a Plan Check runs for a Batch's Plan before its Kickoff when the Batch has three or more issues, or any issue whose Size is large. It runs for every kind of Batch: commands, chat Goals, Recurring Goals and Specs.
- **FR-165 (who):** each of the Floor's required reviewer Agents is given the Plan and its issues' titles and bodies. It also gets the Floor's `always` Guidelines and the names and descriptions of the rest (as for the Manager, FR-105). Each answers with its findings, from none to five. Each finding has a kind and a few sentences. The kinds are:
  - **order:** something is planned before what it depends on;
  - **dependency:** a dependency is missing or wrong;
  - **gap:** the Plan doesn't cover part of what its issues ask;
  - **assignment:** an Agent is wrong for the issue, by Role or Size;
  - **smaller:** fewer or smaller issues would do the same.

  The prompt says never to suggest more scope than the issues ask.
- **FR-166 (the Manager revises once):** the Manager is given every finding. It revises the Plan once, accepting or declining each finding with a one-line reason. There is no second check.
- **FR-167 (no new wait):** a Plan that stands approved (a chat Goal's) starts its Kickoff after the revision, without waiting for the Owner. A Plan that waits for the Owner (a Recurring Goal's, ADR 0018) waits as before, now with its findings beside it.
- **FR-168 (shown):** the whiteboard shows the findings beside the Plan, with the reviewer, the kind, and whether the Manager accepted or declined each, and why. The Plan in the chat lists them the same way.
- **FR-169 (bounded):** the Plan Check's model calls count toward the Batch's Token Caps. A reviewer that fails or takes longer than 2 minutes is left out. When none answers, the Plan goes ahead unchecked, and the whiteboard says so. The Plan Check is an event (`plan.checked`) in the Activity Feed.

### 6.7 Scorecard counts (second release)

- **FR-170 (reviewers):** besides rounds reviewed and blocking comments per round (FR-129), the Scorecard shows reviewers' Unproven comments per round, and the share of their blocking comments whose Proofs held. In a Plan Check, it shows how many findings they raised and how many the Manager accepted.
- **FR-171 (work Stages):** for work Agents it shows the Premise Rounds they were given, and how many ended without a second stall.
- **FR-172 (recorded):** each piece of work's Scorecard record (FR-126) keeps its Proofs' outcomes, its Premise Round if it had one, and its Batch's Plan Check findings, so these counts break down by Agent, Role, Model, Floor and Size like the rest.

## 7. Verification

- **Unit tests:**
  - the verdict schema with Proofs, and how it reads with Proofs required off;
  - when a Proof holds, doesn't hold or couldn't run;
  - Citation lookup against Guidelines and Acceptance Criteria;
  - a reviewer whose comments are all Unproven counting as approved;
  - the first and second stall with and without stall detection;
  - when a Plan Check runs;
  - Sweep deduplication by label and title;
  - the new Scorecard aggregates.
- **Orchestrator scenarios with fake GitHub and a fake sandbox:**
  - scenarios 1 to 5 in §5;
  - a Proof that never touches the branch;
  - a Recurring Goal running a Sweep that files issues and proposes no Plan;
  - QA following a repository's `verify` Skill when it has one, and its general steps when it hasn't.
- **Prompt tests:** the docs Stage names `/technical-writing` and `/unslop`, and the reviewer's prompt explains the three kinds of Proof only when Proofs required is on.
- **Route and component tests:** the Proofs required switch, **Add a Sweep**, Plan Check findings on the whiteboard, and the Scorecard's new columns. Configuration export and import round-trip the new setting.

## 8. Rollout

The first release adds Built-in Skills and labels, and changes no behaviour of a Floor that doesn't use them. The second release adds the Proofs required setting with a migration that leaves every existing Floor off (ADR 0020). It also adds Premise Rounds to every Floor with stall detection on, and Plan Checks to every Floor. Each release has its guide sections:

- the Skills in [Notices and Skills](../guide/notices-and-skills.md);
- Proofs and Premise Rounds in [the issue pipeline](../guide/issue-pipeline.md);
- Plan Checks in [Batches, Plans and memory](../guide/batches-and-memory.md).
