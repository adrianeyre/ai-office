# PRD: Reviewer trials

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #147 (2026-12-26) |
| **Label** | `prd:reviewer-trials` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Known Bug, Reviewer Trial |

## 1. Summary

A Reviewer Trial runs two or more reviewer Models over past pull requests whose bugs are known, and shows what each caught, wrongly blocked and cost.

## 2. Problem

The Scorecard compares reviewer Models only on live work, where a bug nobody noticed goes unseen.

## 3. Settled with the Owner

- **A fair trial** needs at least 5 Known Bugs. With fewer than 10, results are marked as too few to compare.
- **Known Bugs** are added by the Owner: the pull request, the file, the line and what was wrong.
- **The token limit** is 500,000 a trial by default, and can be changed when starting one.
- **Merge Watch's confirmed breaks** can be used as Known Bugs. A break is confirmed as it is for the Scorecard: it had one Suspect, a pull request, and the Owner merged its revert or asked for the fix.

## 4. Non-goals

- **Changing which Model reviews.** The Owner decides.
- **Trials of coders or QA.**
- **Trials across Floors.**

## 5. Key scenarios

1. **Two Models.** The Owner has 12 Known Bugs on 9 pull requests, and picks two Models. One catches 9 and wrongly blocks 2 at an estimated $1.40. The other catches 7, blocks 1 and costs $0.30.
2. **Too few.** With 6 Known Bugs the trial runs, and its results say there are too few to compare. With 4 it cannot be started.
3. **Out of tokens.** The limit is reached after 5 of 9 pull requests. The trial stops and compares the Models on those 5.

## 6. Functional requirements

### 6.1 Known Bugs

- **FR-370 (adding):** the Owner gives a pull request's number, a file it changes, a line and what was wrong. AI Office keeps the commits it was reviewed at: the last commit AI Office reviewed, or its head if none. Only a file changed there is accepted.
- **FR-371 (from Merge Watch):** a confirmed break's pull request is offered as a Known Bug until it has one. AI Office fills in its number and the checks it broke. The Owner gives the file and line, since a check says where it failed, not where the bug is.

### 6.2 A trial

- **FR-372 (starting):** the Owner picks two to four Models and a token limit from 50,000 to 5,000,000. One trial runs at a time on a Floor, and the Owner can stop it.
- **FR-373 (the same work):** each Model gets the same prompt for the same pull requests, as they stood at the review: the diff, the changed files and the issue as it was then.
- **FR-374 (not told):** the prompt is a live review's. It does not say that it is a trial or that a bug is known. Guidelines and memory are left out, as either may have been written because of the bug.
- **FR-375 (caught):** a Known Bug is caught by a blocking comment on its file within 10 lines of it. A blocking comment that catches none is counted as a wrong block. The Owner can read each one, since it may have found something real.
- **FR-376 (limit):** the Models take each pull request in turn. A pull request is started only if what is left should cover it for every Model. When it would not, the trial stops and reports those it finished. A trial cut short by a restart does the same.
- **FR-377 (no trace elsewhere):** a trial posts nothing on GitHub, moves no issue, records no verdict and does not count on the Scorecard. Its tokens count in Analytics and in the AI Accounts' usage, as they were used.
- **FR-378 (results):** for each Model: Known Bugs caught, wrong blocks, answers that could not be read, tokens and estimated cost. Results are kept until the Owner deletes them.
- **FR-379 (events):** starting and ending are events in the Activity Feed.

## 7. Verification

- **Unit tests:** caught and wrong blocks, the limit, and the smallest numbers.
- **Orchestrator scenarios with fake Models:** 1 to 3 in §5, a restart, and a pull request changed since its review.
- **Prompt tests:** nothing in a trial's prompt names the bug or a trial.
- **Component tests:** adding a Known Bug, starting, and results marked too few.

## 8. Split into issues

1. Known Bugs the Owner adds (FR-370).
2. Running and scoring a trial (FR-372 to FR-379).
3. Known Bugs from Merge Watch (FR-371).
