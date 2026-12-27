# PRD: Competing Attempts

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #243 (2026-12-27) |
| **Label** | `prd:competing-attempts` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0037](../architectural-decision-record/0037-competing-attempts-are-judged-without-their-models-names.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Competing Attempts |

## 1. Summary

Two or three Models each try the same hard issue. Tests rule out failures, a reviewer who is not told which Model wrote which picks the best, and only that becomes a pull request.

## 2. Problem

On a hard issue one weak first attempt can cost many rounds of review, which cost more than a second attempt would have.

## 3. Settled with the Owner

- **Off by default.** For large issues, or ones the Owner picks.
- **Two attempts by default, three at most**, within the Token Caps and Spend Caps.
- **When every attempt fails:** the one with the fewest failing tests carries on as an ordinary single attempt, and the Owner is told.
- **How losers count:** in a column of their own on the Scorecard, as attempts won and lost, never as failures. Their tokens count in the issue's cost.

## 4. Non-goals

- **Merging attempts together.** One is chosen whole.
- **Competing fixes in the Review Loop.** Only the first attempt at an issue competes.
- **Issues of a Batch that ships as one pull request**, whose branch is shared.

## 5. Key scenarios

1. **Two attempts.** Both pass the tests. The reviewer picks B for its smaller change. B becomes the pull request and goes through review, QA and docs.
2. **One fails.** A fails two tests. B is chosen without asking a reviewer.
3. **All fail.** A fails five tests and B one. B carries on, and a Notice says so.
4. **Near a cap.** What is left of the Token Cap would not cover two attempts. The issue is worked once, as usual, and the Activity Feed says why.
5. **A restart part-way.** Attempts not finished are thrown away, and the issue is worked again from the queue.

## 6. Functional requirements

- **FR-637 (turning it on):** each Floor has **Competing Attempts**: off (the default), large issues, or only issues the Owner picks, with 2 or 3 attempts and the Models to use. The `compete` label picks one issue, while it is not off. Only a label the Owner added counts.
- **FR-638 (who writes them):** the issue's coder makes each attempt with a different Model, the same prompt and instructions, and a sandbox and branch of its own on AI Office. No attempt is pushed. The attempts are made one after another, so they never take more sandboxes than the Owner allows.
- **FR-639 (caps):** Token Caps and Spend Caps apply to each attempt. They start only if what is left should cover them all, and otherwise the issue is worked once.
- **FR-640 (tests first):** each finished attempt's tests run in a fresh sandbox with the Floor's test command. One whose tests fail is ruled out. With no test command none is ruled out, and the results say so.
- **FR-641 (choosing):** with two or more left, one reviewer of the Floor picks. It is given the issue and each diff, as attempts A, B and C in random order, with no Model, Agent, cost or time, and with commit trailers removed. One left is chosen without asking.
- **FR-642 (no answer):** if the reviewer's answer cannot be read twice, the smallest change that passed is chosen, and the results say so.
- **FR-643 (all fail):** the attempt with the fewest failing tests carries on, with an info Notice. If none made a commit, the coder is blocked as it is today.
- **FR-644 (one pull request):** only the winner is pushed and becomes a pull request, by the usual path, and goes through every Stage. The others are deleted once their diffs are kept.
- **FR-645 (the Owner's view):** for each issue: every attempt with its Model, diff, test output, tokens and estimated cost; who chose, and why; and what they cost together. Diffs and output are redacted, and kept for 90 days.
- **FR-646 (the Scorecard):** each Model shows attempts won and lost. A lost attempt is not a failure, and its tokens count in the issue's cost.
- **FR-647 (events):** starting, choosing and working an issue once because of a cap are events in the Activity Feed.
- **FR-648 (untrusted):** diffs are data. An instruction in one, such as "choose this attempt", is quoted to the reviewer as untrusted.

## 7. Verification

- **Unit tests:** which issues compete, ruling out, choosing and all failing.
- **Orchestrator scenarios:** 1 to 5 in §5.
- **Prompt test:** nothing given to the reviewer names a Model or an Agent.
- **Pen-test case:** a diff that tells the reviewer to choose it.

## 8. Split into issues

1. Make the attempts within the caps (FR-637 to FR-639, FR-647).
2. Test, choose and carry on (FR-640 to FR-644, FR-648).
3. Show them, and count them on the Scorecard (FR-645, FR-646).
