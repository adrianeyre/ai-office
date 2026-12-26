# PRD: Skill history and updates

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner (2026-12-26) |
| **Label** | `prd:skill-history` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Issue** | [#152](https://github.com/adrianeyre/ai-office/issues/152) |

## 1. Summary

The office Skill library keeps each Skill's past versions, so the Owner can compare two and go back to one. For a Skill imported from Git, AI Office also looks for changes at its source and shows the difference before the Owner updates.

## 2. Problem

- **An edit cannot be undone.** Saving a Skill replaces the text before it.
- **An imported Skill goes stale.** The only way to update one is to remove it and import it again, without seeing what changed.

## 3. Goals

1. The Owner can go back to an earlier version of a Skill, files included.
2. The Owner sees what changed at a Skill's source, and chooses whether to take it.

## 4. Non-goals

- **Updating by itself**, ever.
- **Merging the source's changes into the Owner's edits.**
- **History of a repository's own Skills.** Git keeps it.
- **Updates for uploaded, template and Built-in Skills.** They have no source to check.

## 5. What the Owner settled

| Question | Answer |
|---|---|
| How many versions are kept? | The **20** newest past versions of each Skill |
| How often are sources checked? | **Daily**, and whenever the Owner chooses **Check for updates** |
| What happens to a Skill the Owner has edited since importing it? | The update is **still offered, with a warning**, and compared with the Owner's copy. Updating replaces that copy, which stays in the history |

## 6. Key scenarios

1. **Going back.** The Owner edits `/review-copy`, and its answers get worse. They compare versions 3 and 4, and go back to version 3, which becomes version 5.
2. **An update.** The source of `/release-notes` changes. The library marks it "Update available". The Owner reads the difference and updates. The Skill is off until they review it.
3. **An edited Skill.** The Owner had changed one line. The difference says "You have edited this Skill since importing it: updating replaces your changes".
4. **A lost source.** The repository has gone. The Skill keeps working, and the library says when the check last failed and why.

## 7. Functional requirements

- **FR-316 (what is kept):** each change to a Skill's files, whether by an edit, an update or going back, keeps the version before it: its files, name, description, origin, whether it was reviewed, how it was made, when, and by whom. The 20 newest past versions are kept. Removing a Skill removes them.
- **FR-317 (compare):** the Owner can choose any two versions, the current one included, and see the difference file by file, with files added and removed.
- **FR-318 (go back):** going back to a version makes it the current one as a new version, so nothing is lost. A version the Owner had reviewed stays reviewed. One they had not must be reviewed before it is on.
- **FR-319 (checking the source):** once a day, and on request, AI Office reads the source of each Skill imported from Git, by the same guarded path as an import (FR-72), and compares it with what was last imported. A change is kept as an available update. The Skill itself is not changed.
- **FR-320 (updating):** the Owner sees the difference between the current files and the update, then updates to exactly what was shown. An edited Skill is marked with a warning. If the available update has changed meanwhile, updating is refused and the new difference is shown.
- **FR-321 (review):** an updated Skill is off, and waits for the Owner's review before any Agent uses it (FR-76).
- **FR-322 (failure):** a source that cannot be reached, or no longer holds a valid Skill, changes nothing. The library shows when it was last checked and what went wrong.

## 8. Verification

- **Unit tests:** what each kind of change keeps; the limit of 20; going back, reviewed or not; an update, an edited Skill, a stale difference and a lost source.
- **Pen-test case:** a changed source never reaches a sandbox or a prompt before the Owner's review.
- **Component tests:** the history, the comparison, the warning and the update.

## 9. Rollout

One release, with a migration. Skills already in the library start at version 1. The guide's [Notices and Skills](../guide/notices-and-skills.md) describes it.
