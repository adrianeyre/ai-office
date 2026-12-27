# PRD: Migration Campaigns

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #246 (2026-12-27) |
| **Label** | `prd:migration-campaigns` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Campaign, Place |

## 1. Summary

One large change, made as many small pull requests. The Owner approves the list of files and one sample. The rest follow it in small groups.

## 2. Problem

A change that touches hundreds of files is too large to review as one pull request, and too dull to file as fifty issues.

## 3. Settled with the Owner

- **Finding the places:** the Manager proposes a search pattern, or the Owner writes one. Plain code runs it, and the Owner confirms the files. Progress is counted by running it again.
- **On the whiteboard:** a Campaign has a board of its own, showing what is done, under way and left. A Batch is a set of issues planned at once; a Campaign makes its issues one at a time, as each group merges.
- **One sample first**, which the Owner approves.
- **It stops when two in a row fail.**

## 4. Non-goals

- **Several groups at once.** One at a time keeps the default branch working and each group easy to undo.
- **Campaigns across Floors.**
- **Finding places by asking a Model.** It may suggest the pattern, never the list.

## 5. Key scenarios

1. **Renaming an API.** The pattern finds 143 files. The Owner confirms. The sample changes 5, and the Owner merges it. 14 groups of up to 10 follow.
2. **The sample is wrong.** The Owner sends it back with a comment, and nothing else starts.
3. **Two fail in a row.** The Campaign stops with an action Notice. The Owner changes the instructions and resumes it.
4. **Paused over a weekend.** The group under way finishes. The next waits until the Owner resumes.
5. **A restart.** The Campaign carries on with the same group. No group is filed twice.
6. **A broken default branch.** CI fails after a group merges. The next group waits until it is mended.

## 6. Functional requirements

- **FR-661 (what one is):** a Campaign has a name, instructions, a search pattern with optional file globs, and a group size of 1 to 25 files, 10 by default.
- **FR-662 (finding places):** AI Office searches the default branch's latest commit for the pattern, without checking anything out or running anything from it. A **Place** is a file with a match. The Owner sees every one, and can leave some out, before confirming.
- **FR-663 (the pattern):** the Manager can propose one from the Owner's words. It is only ever used as a search pattern, with a time limit.
- **FR-664 (the sample):** the first group has at most 5 files. Its pull request always waits for the Owner, whatever the Merge Policy. No other group begins until the Owner has merged it.
- **FR-665 (the rest):** each group is one ordinary issue and one pull request, with the instructions, its files and the sample's diff to follow. It goes through every Stage and the Floor's Merge Policy.
- **FR-666 (one at a time):** the next begins once the last has merged and the default branch's checks passed on that commit. While they fail, it waits and says so. A Floor without checks goes on after the merge, and a check that usually runs is waited for 15 minutes to start. One Campaign is under way on a Floor at a time.
- **FR-667 (stopping):** a group fails when its issue is closed without being merged or handed to the Owner as blocked. When two in a row fail, the Campaign stops with an action Notice.
- **FR-668 (pausing):** the Owner can pause, resume and end it. Pausing lets the group under way finish. A failed group's issue and pull request are closed, and its files go back to what is left.
- **FR-669 (a restart):** everything is kept in the database, and a group is filed at most once.
- **FR-670 (counting again):** after each merge the pattern runs again. A new match is added to what is left, a file no longer matching is done, and one that still matches after its group merged is shown as such and is not tried again by itself.
- **FR-671 (the board):** shows done, under way and left, by group and by file, with links to each issue and pull request.
- **FR-672 (finishing):** with nothing left, it ends with an info Notice.
- **FR-673 (events):** starting, approving the sample, each group, pausing, stopping and ending are events in the Activity Feed.

## 7. Verification

- **Unit tests:** groups, counting again, and two failures in a row with a success between.
- **Orchestrator scenarios:** 1 to 6 in §5.
- **Merge test:** the sample waits on a Floor that merges automatically.
- **Pen-test case:** a pattern written to run for ever, or to be read as an option, does neither.

## 8. Split into issues

1. Find and confirm the places (FR-661 to FR-663).
2. The sample, then the rest (FR-664 to FR-670, FR-672, FR-673).
3. The board (FR-671).
