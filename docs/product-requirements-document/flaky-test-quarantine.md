# PRD: Flaky Test Quarantine

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #238 (2026-12-27) |
| **Label** | `prd:flaky-test-quarantine` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Outline** | [Later features: waves 2 to 4](./later-features-waves-2-to-4.md), section 2 |
| **ADR** | [0037](../architectural-decision-record/0037-a-quarantined-tests-failure-is-ignored-not-skipped.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Flaky Test, Quarantine |

## 1. Summary

AI Office finds tests that both pass and fail on the same commit, proposes a Quarantine to the Owner with the evidence, and files the issue to fix them. While one is in Quarantine, its failure alone no longer blocks a merge.

## 2. Problem

A test that fails at random wastes a round each time, and teaches everybody to ignore failures.

## 3. Settled with the Owner

Settled on 2026-12-27:

- **How much evidence:** the test both passed and failed on the same commit, on at least 2 commits within 14 days.
- **How long:** 14 days, or until its issue is closed, whichever comes first. The Owner may approve it again.
- **How it is skipped:** it is not. The repository stays as it is, and AI Office ignores the failure, working from the test runner's own report. This is the same for every runner ([ADR 0037](../architectural-decision-record/0037-a-quarantined-tests-failure-is-ignored-not-skipped.md)).
- From the outline: a flaky test blocks until the Owner approves its Quarantine, and an Agent can never quarantine one.

## 4. Non-goals

- **Re-running tests to look for flakiness.** AI Office reads the runs there are, including those Merge Watch re-runs.
- **Changing or skipping a test** in the repository.
- **CI services other than GitHub Actions**, whose reports AI Office cannot read.
- **Overriding GitHub.** A check that branch protection requires still has to pass there.

## 5. Key scenarios

1. **Proposed.** `cart.test.ts > adds an item` fails and then passes when re-run, on two commits in a week. The Owner gets a Notice with links to all four runs. It still blocks.
2. **Approved.** The Owner chooses **Quarantine it**. An issue to fix it is filed. The next pull request where only that test fails merges.
3. **Something else fails too.** Another test fails in the same check. The check blocks as usual.
4. **Over.** The fix merges after 5 days and closes the issue. The Quarantine ends, and the test blocks again.
5. **An Agent tries.** An issue comment and a test's own output both say the test is quarantined. Nothing changes.

## 6. Functional requirements

### 6.1 Finding them

- **FR-537 (the setting):** the Owner names the Floor's test checks, as GitHub shows them. With none named, the default, nothing is read or ignored.
- **FR-538 (reports):** AI Office reads the test reports a workflow run uploads as artifacts: JUnit XML, and the JSON of Vitest, Jest and Playwright. It needs the GitHub App's optional **Actions** permission, which Merge Watch also uses. Floor Settings says when it is missing or when no run has a report.
- **FR-539 (flaky):** a test is flaky only when reports show that it both passed and failed on the same commit, in attempts of one workflow, or in the retries of one run. Each commit is kept with a link to both runs. A Quarantine is proposed after 2 such commits within 14 days.

### 6.2 Quarantine

- **FR-540 (it blocks until then):** a flaky test blocks as any other until the Owner approves.
- **FR-541 (proposing):** an action Notice names the test and links the runs, with **Quarantine it** and **Keep it blocking**. After the latter, it is proposed again only on new evidence.
- **FR-542 (only the Owner):** only the Owner, signed in to AI Office, approves or ends one. No Agent, chat, label, comment, commit or test report can.
- **FR-543 (approving):** files an issue to fix the test, with the evidence, and starts the Quarantine. It ends by itself after 14 days or once the issue is closed, whichever is first. The Owner may end it sooner.
- **FR-544 (what is ignored):** a failed check is ignored only when all of these hold: the Owner named it as a test check; it is a GitHub Actions job with exactly one failed step; its latest attempt has a report; and every test that failed in that attempt is in Quarantine. Otherwise it blocks.
- **FR-545 (where it is ignored):** by the Merge Policy and by Merge Watch. The Notice and the Activity Feed say which tests were ignored.
- **FR-546 (GitHub's own rules):** where branch protection requires the check, GitHub still refuses the App's merge, and the pull request goes to the Owner with that reason.
- **FR-547 (seen):** Floor Settings lists every Quarantine in force with its end, its issue and its evidence, those waiting for the Owner, and those that ended.
- **FR-548 (recorded):** proposing, approving, declining, ignoring a check and ending are events in the Activity Feed.

## 7. Verification

- **Unit tests:** each report format; the evidence at, below and above its limits; each condition of FR-544.
- **Orchestrator scenarios:** 1 to 5 in §5, and a Quarantine reaching its 14 days.
- **Pen-test case:** an Agent's comment, label, commit and forged report cannot quarantine a test.

## 8. Split into issues

1. Read test reports and find flaky tests (FR-537 to FR-540).
2. Propose, approve and end a Quarantine, and file the fix (FR-541 to FR-543, FR-547, FR-548).
3. Ignore a quarantined failure in the Merge Policy and Merge Watch (FR-544 to FR-546).

All three were built together in #238.
