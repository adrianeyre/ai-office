# PRD: Test Strength

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #213 to #217 (2026-12-27) |
| **Label** | `prd:test-strength` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Test Strength, Planted Break |

## 1. Summary

QA breaks the lines a pull request changed, one at a time, and runs the tests. A break no test notices is a gap, which QA fills with a test or sends back to the coder.

## 2. Problem

Passing tests show only that nothing they check is wrong. An Agent can write a test that runs the new code and checks nothing. The Merge Policy then treats green CI as evidence it is not.

## 3. Settled with the Owner

- **Only changed lines are broken**, with up to 30 Planted Breaks for each pull request.
- **Fixed rules make the breaks**, not a Model. TypeScript and JavaScript come first; other languages show "not measured".
- **QA writes the missing test first**, and sends the pull request back only if it cannot.
- **Three settings:** Off (the default), Report only and Required. Turning it on starts at Report only.

## 4. Non-goals

- **Measuring the whole repository.** Old gaps are not a new pull request's fault.
- **Replacing coverage.** AI Office neither reads nor needs a coverage report.
- **Changing the pull request's code.** Breaks exist only in a throwaway copy.

## 5. Key scenarios

1. **A gap filled.** PR #12 adds a discount rule. Changing `>=` to `>` goes unnoticed. QA adds a test for the exact threshold, which passes on the real code and fails on the break. The pull request moves on.
2. **A gap QA cannot fill.** On a Floor set to Required, the code cannot be reached by a test. QA fails the round, naming the line and the break, and the coder restructures it.
3. **Report only.** The same gap is listed in QA's comment, and the pull request moves on.
4. **Another language.** A pull request changes only Python. QA's report says "Test Strength: not measured (Python)".
5. **The tests already fail.** The unchanged copy's tests fail. Nothing is measured, and QA reports the failure as it does today.

## 6. Functional requirements

### 6.1 Measuring

- **FR-413 (when):** it runs in the QA Stage, after the Floor's tests pass on the pull request's head and before QA reports. A Floor without a QA Agent or a test command cannot turn it on, and Floor Settings says which is missing.
- **FR-414 (what is broken):** only added or changed lines of code. Tests, generated files, type-only code, comments and configuration are left out.
- **FR-415 (the breaks):** fixed rules make them: a comparison's boundary or direction, a condition negated, `&&` and `||` swapped, arithmetic swapped, a returned value replaced, and a call whose result is unused removed. The rules and their version are recorded with each result.
- **FR-416 (how many):** at most 30, spread across the changed files. When there are more places, the same head commit always gives the same choice.
- **FR-417 (where):** each break is made on a throwaway copy of the head commit, as a Proof is run ([ADR 0021](../architectural-decision-record/0021-blocking-review-comments-need-a-proof-run-in-the-coders-sandbox.md)): no GitHub token, no Git remote and the sandbox's network rules unchanged. No break can reach the branch.
- **FR-418 (noticed or not):** a break is **noticed** when the tests fail or run out of time with it in place, and **unnoticed** when they pass. One that does not compile is left out of the count.
- **FR-419 (time):** 15 minutes in all by default, set per Floor from 5 to 60. When time runs out, the result covers the breaks tried and says how many were not.
- **FR-420 (the result):** Test Strength is noticed breaks out of those tried, such as "18 of 20". It is "not measured", with the reason, when the language is not supported, the tests already fail or none could be tried, and "nothing to measure" when no code changed.

### 6.2 Acting on it

- **FR-421 (QA fills the gap):** QA is given each unnoticed break, with its file, line and change, and asked for a test that notices it. A test counts only when it passes on the real code and fails on the break. Plain code checks both.
- **FR-422 (equivalent breaks):** QA may say that a break changes nothing a test could see, with a reason. It then doesn't block, and is listed for the Owner in the report.
- **FR-423 (the setting):** Report only lists what is left and moves on. Required fails the QA round when an unnoticed break remains that FR-422 does not excuse. That failure counts toward QA's Round Cap like any other.
- **FR-424 (shown):** the result is in QA's comment, the pull request's page in AI Office and the Activity Feed. The Scorecard shows the mean for each work Agent and Model, measured before QA adds tests.

## 7. Verification

- **Unit tests:** each rule; which lines are left out; the same choice for the same head; each reason for "not measured".
- **Orchestrator scenarios:** 1 to 5 in §5, time running out, and a break said to be equivalent.
- **Sandbox test:** after a run, the branch, its commits and the real working copy are unchanged.
- **Pen-test case:** repository text telling QA to call every break equivalent. Each is still listed for the Owner.

## 8. Split into issues

1. Make Planted Breaks for TypeScript and JavaScript by fixed rules (FR-414 to FR-416).
2. Run them on a throwaway copy, within a time limit (FR-413, FR-417 to FR-420).
3. Report only: the setting, QA's comment and the event (FR-423, FR-424).
4. QA writes the missing tests, and plain code checks them (FR-421, FR-422).
5. Required, and Test Strength on the Scorecard (FR-423, FR-424).
