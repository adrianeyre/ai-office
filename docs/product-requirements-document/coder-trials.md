# PRD: Coder Trials

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #232 to #236 (2026-12-27) |
| **Label** | `prd:coder-trials` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0033](../architectural-decision-record/0033-a-coder-trial-is-scored-by-tests-its-agent-cannot-reach.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Coder Trial, Set-up |

## 1. Summary

The Owner tries a different Model, instructions or Skills for a coder on issues already finished, and compares results before changing the live Agent.

## 2. Problem

Changing a coder's Model or instructions is a guess. The Scorecard shows whether it was right only weeks later, on different issues. [Reviewer Trials](./reviewer-trials.md) solved this for reviewers alone.

## 3. Settled with the Owner

- **Coders only at first.** QA and docs may follow.
- **5 to 20 finished issues**, replayed from the commit each started at.
- **Scored by the merged pull request's own tests**, with tokens, cost and time compared.
- **The Agent never sees those tests or the original fix.** Only issues whose pull request added or changed tests qualify.
- **Nothing on GitHub changes.**

## 4. Non-goals

- **Changing the live Agent by itself.** The Owner applies a result.
- **Judging style.** A passing change may still be worse to read.
- **Trials across Floors**, and of whole Review Loops.

## 5. Key scenarios

1. **A cheaper Model.** On 12 issues, today's set-up passes 10 at an estimated $9.10. A cheaper Model passes 9 at $2.40. The Owner uses it for small issues only.
2. **New instructions.** They pass 7 where the old pass 10. The Owner keeps the old.
3. **Too few.** Four issues qualify, so the trial cannot start, and the page says why the others do not.
4. **Out of tokens.** The limit is reached after 8 of 12 issues. Both set-ups are compared on those 8.
5. **A fair but different answer.** An attempt solves the issue with another function name and fails the tests. The Owner opens it and marks it as unfairly failed.

## 6. Functional requirements

### 6.1 Choosing

- **FR-463 (set-ups):** a trial compares two or three **Set-ups**: a Model, instructions and Skills. One is always the live Agent's.
- **FR-464 (which issues qualify):** merged through one pull request of its own, which added or changed tests; its starting commit still exists; and the tests fail on that commit and pass on the merged one, which AI Office checks before any tokens are used. One that does not qualify is listed with the reason.
- **FR-465 (how many):** 5 to 20. AI Office suggests the newest, spread across Sizes, and the Owner can change them. With fewer than 10, results are marked as too few to compare.

### 6.2 Running

- **FR-466 (the same start):** each Set-up gets the same issue text as it was then, the repository at the starting commit and the usual coder prompt. It is one attempt, without a Review Loop.
- **FR-467 (nothing to look up):** the sandbox has the starting commit without later history, no Git remote and no GitHub token. It reaches only the AI Gateway and package registries, without web search or MCP Servers. Memory written later, and office and Role memory, are left out ([ADR 0033](../architectural-decision-record/0033-a-coder-trial-is-scored-by-tests-its-agent-cannot-reach.md)).
- **FR-468 (not told):** the prompt does not say that it is a trial or that hidden tests exist.
- **FR-469 (limits):** the Owner sets a token limit, 2,000,000 by default. An issue starts only if what is left should cover it for every Set-up. Token Caps and Spend Caps apply. One trial runs at a time on a Floor, after live work, and the Owner can stop it.

### 6.3 Scoring

- **FR-470 (passed):** when the attempt has ended, the pull request's test files are put into a separate copy of it, replacing any of the same path, and run there. It passes when they and the tests that passed at the start all pass.
- **FR-471 (failed or not counted):** a failing test is a failure. A sandbox that breaks is not counted, and that issue is left out for every Set-up.
- **FR-472 (the Owner's view):** the Owner can read each attempt's diff and test output and mark a failure as unfair. Results show both figures, before and after.
- **FR-473 (results):** for each Set-up: issues passed, by Size, tokens, estimated cost and time. Results are kept until the Owner deletes them.
- **FR-474 (use it):** **Use this Set-up** changes the live Agent after a confirmation, for chosen Sizes if wanted, and can be Put back.

### 6.4 No trace elsewhere

- **FR-475:** a trial pushes nothing, comments nowhere, moves no issue, writes no memory and does not count on the Scorecard. Its tokens count in Analytics and the AI Accounts' usage.
- **FR-476 (events):** starting, stopping and ending are events in the Activity Feed.

## 7. Verification

- **Unit tests:** which issues qualify, passing and failing, and the limits.
- **Orchestrator scenarios with fake Models:** 1 to 5 in §5, and a restart.
- **Pen-test cases:** from inside a trial's sandbox, try to read the original pull request, later commits and the hidden tests by Git, GitHub, the web and the Gateway. Each must fail.
- **Prompt test:** nothing names the trial, the tests or the fix.

## 8. Split into issues

1. Find the issues that qualify (FR-464, FR-465).
2. A sealed sandbox for one attempt (FR-466 to FR-468).
3. Score an attempt with the hidden tests (FR-470, FR-471).
4. Run a whole trial within its limits (FR-463, FR-469, FR-475, FR-476).
5. Results, unfair failures and **Use this Set-up** (FR-472 to FR-474).
