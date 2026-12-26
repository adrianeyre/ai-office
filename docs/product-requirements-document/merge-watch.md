# PRD: Merge Watch

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #108 to #114 (2026-12-26) |
| **Label** | `prd:merge-watch` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Merge Watch, Suspect |
| **Decisions** | [ADR 0024](../architectural-decision-record/0024-ai-office-prepares-a-revert-and-the-owner-merges-it.md) (reverts) |

## 1. Summary

AI Office stops looking once a pull request merges. Merge Watch follows each Floor's default branch after every change to it. When a check that passed before now fails, it names the merges that may have caused it, holds further automatic merges, and prepares a revert for the Owner to merge or a fix for a coder to make.

## 2. Problem

- **The merge gate checks the pull request's head, not the result.** Two pull requests that each pass alone can break the default branch together.
- **Nobody is told.** A red default branch shows only on GitHub, while Agents keep starting work from it.
- **Automatic merges carry on**, burying the change that broke it under others.
- **Breaking the default branch leaves no trace** on the Scorecard.

## 3. Goals

1. The Owner knows the default branch is broken as soon as its CI says so, and which merges may be the cause.
2. Nothing merges automatically onto a broken default branch.
3. Getting back to green takes one choice from the Owner.

## 4. Non-goals

- **Merging a revert without the Owner** (ADR 0024).
- **Testing each merge to find the culprit.** Suspects are named from what CI reports. A bisecting run may come later.
- **Watching deployments or production.** Only the default branch's checks are read.
- **Repositories without CI.** With no checks on the default branch there is nothing to watch.

## 5. Key scenarios

1. **One Suspect.** PR #31 merges automatically on `web-shop`. The `test` check, green on the commit before, fails, and fails again when re-run. The Owner gets "`web-shop`'s default branch is broken: `test` fails since PR #31", with a revert pull request ready. They choose **Merge the revert**. The branch goes green and automatic merges resume.
2. **Two Suspects.** PRs #40 and #41 merge a minute apart. CI reports only on the second commit, and fails in `src/cart.ts`, which #41 changed. The Notice lists #41 first, then #40, and prepares no revert.
3. **Fix forward.** The Owner chooses **Have the coder fix it**. A new issue, linked to the original and quoting the failure, goes to the front of the Floor's queue. Its pull request waits for the Owner even though the Floor merges automatically.
4. **A flaky test.** `e2e` fails, is re-run once and passes. No Notice is raised; the Activity Feed records it.
5. **The Owner's own push.** A direct push breaks the build. The Owner is told, and automatic merges pause, but no revert is offered.

## 6. Functional requirements

### 6.1 Watching

- **FR-202 (what is watched):** after every change to a Floor's default branch, whoever made it, AI Office reads the check runs on the new head, by webhook when webhooks are on and by polling otherwise.
- **FR-203 (what counts as broken):** the default branch is **broken** when a check that passed on the latest earlier default-branch commit where it finished now fails. A check that was already failing, or has no earlier result, does not count.
- **FR-204 (re-run once):** where the Owner has granted the GitHub App the optional **Actions: read and write** permission, a failed GitHub Actions check is re-run once before the branch counts as broken. Without it, or for a check from another CI service, the first failure counts and the Notice says "not re-run, so this may be a flaky test".
- **FR-205 (green again):** the branch stops being broken when every check that broke it passes on the default branch's head.
- **FR-206 (setting):** Merge Watch is on by default for every Floor, existing ones included, with a switch in the Merge Policy settings. A Floor whose default branch has no checks says "Not watched: no CI on the default branch".

### 6.2 While it is broken

- **FR-207 (automatic merges pause):** no pull request on the Floor merges automatically while its default branch is broken. Those held say why, and are looked at again once it is green. Coding, review, QA and docs carry on.
- **FR-208 (the Owner still can):** **Approve and merge** keeps working, with a warning that the default branch is broken.
- **FR-209 (told):** one action Notice per break names the failed checks, links their runs and lists the Suspects. The Floor's wall board shows the default branch as broken. The Notice closes itself once the branch is green.

### 6.3 Finding and fixing the cause

- **FR-210 (Suspects):** the Suspects are every pull request merged, and every direct push made, after the last commit on which the failed check passed. Those whose changed files are named in the check's summary or annotations come first, then the newest.
- **FR-211 (the revert):** when there is exactly one Suspect and it is a pull request AI Office opened, the App opens a pull request that reverts it, authored as the Owner (ADR 0002). It is never merged automatically (ADR 0024). When GitHub cannot revert it cleanly, the Notice says so and offers the fix instead.
- **FR-212 (the Owner's choices):** the Notice offers **Merge the revert** (when there is one), **Have the coder fix it** and **Leave it to me**. The last closes an unmerged revert; automatic merges stay paused until the branch is green.
- **FR-213 (the fix):** **Have the coder fix it** files an issue linked to each Suspect, with the failed checks' output quoted as untrusted data, at the front of the Floor's queue. Its pull request goes through every Stage and always waits for the Owner's approval.
- **FR-214 (recorded):** breaks, re-runs, Suspects, pauses, reverts and recoveries are events in the Activity Feed. The Scorecard counts "broke the default branch" for the Agents and Models behind a Suspect only when it was the single Suspect and the Owner merged its revert or asked for the fix.

## 7. Verification

- **Unit tests:** broken against already failing, no earlier result, and flaky; Suspects and their order; when a revert is and is not prepared; when the Scorecard counts a break.
- **Orchestrator scenarios with fake GitHub:** scenarios 1 to 5 in §5, with webhooks and with polling.
- **Pen-test cases:** instructions hidden in a check's output reaching the coder only as quoted, untrusted data; a check run reported by an unexpected App.
- **Component tests:** the Notice's choices, the wall board's broken state and the Merge Policy switch.

## 8. Rollout

Watching, Notices and the pause ship first, then the revert and the fix, then the Scorecard count. The guide's [issue pipeline](../guide/issue-pipeline.md) and [setting up a Floor](../processes/setting-up-a-floor.md) describe it, the latter with the optional permission. It uses no tokens until the Owner asks for a fix.
