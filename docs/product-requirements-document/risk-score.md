# PRD: Risk Score

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #218 to #220 (2026-12-27) |
| **Label** | `prd:risk-score` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0030](../architectural-decision-record/0030-a-risk-score-is-fixed-rules-and-never-lifts-a-hold.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Risk Score, Merge Policy |

## 1. Summary

Each pull request gets a Risk Score of Low, Medium or High, with the reasons. A Floor may merge automatically only up to the Risk Score its Owner chooses.

## 2. Problem

The Merge Policy is all or nothing. The Owner either approves every small change by hand, or lets a change to sign-in merge as easily as a corrected typo. Owner-only Paths help only where the Owner thought to list a path.

## 3. Settled with the Owner

- **Fixed rules, not a Model**, using the files touched, lines changed, Dependent Code, Test Strength, review rounds and the Model's Scorecard.
- **A third Merge Policy:** merge automatically up to a chosen Risk Score, Low at first.
- **Every existing hold stays.** No Floor changes until its Owner chooses the new policy.

The thresholds in FR-426 to FR-428 are this PRD's proposal, for the Owner to approve with it.

## 4. Non-goals

- **Predicting bugs.** The score says how much care a change deserves.
- **Replacing review or QA.** Every Stage runs whatever the score.
- **Loosening any hold**, on any Floor.

## 5. Key scenarios

1. **Low.** PR #20 changes 14 lines of one component, with a Test Strength of 6 of 6, approved in the first round. On a Floor set to Low, it merges automatically.
2. **High.** PR #21 changes `src/auth/session.ts`. It goes to the Owner: "not merged automatically: High risk, as it changes sign-in (`src/auth/session.ts`)".
3. **Not measured.** PR #22 changes only Python, so its Test Strength is not measured. It is Medium, and says so.
4. **Low, but held.** PR #23 changes one line of `package.json`. It scores Low and still goes to the Owner, because it changes what CI runs.

## 6. Functional requirements

### 6.1 The score

- **FR-425 (when):** worked out when the issue reaches `ready-to-merge`, for the head commit that would merge, and again whenever that commit changes. A score for another commit is never used.
- **FR-426 (High):** any one of these makes it High:
  - it changes a sensitive path (FR-429);
  - it changes more than 800 lines, counted as the changed-lines limit counts them;
  - Dependent Code finds its changed names in more than 20 other files;
  - Test Strength is below 60%;
  - it needed 5 or more rounds of the Review Loop.
- **FR-427 (Low):** it is Low only when nothing makes it High and all of these hold:
  - at most 200 lines changed;
  - Dependent Code in at most 5 other files;
  - Test Strength of at least 85%, or nothing to measure;
  - at most 2 rounds of the Review Loop;
  - the coder's Model has at least 20 merged issues of that Size on the Scorecard in 90 days, and at most 5% of them broke the default branch.
- **FR-428 (Medium):** anything else, including when any input is missing or could not be measured. Missing evidence never makes a score Low.
- **FR-429 (sensitive paths):** each Floor has a list of globs for sign-in, payments, secrets, database migrations and deployment, filled with common ones and editable by the Owner. Unlike an Owner-only Path, a sensitive path affects only the score.
- **FR-430 (reasons):** the score always comes with every rule that decided it, in plain words with the measured value. The rules' version is kept with it.

### 6.2 The Merge Policy

- **FR-431 (the third choice):** **Merge automatically up to a Risk Score I choose**, Low by default, or Medium. High cannot be chosen: that is what **Merge automatically** does.
- **FR-432 (only ever a further condition):** every check and hold of an automatic merge applies first and unchanged: required reviewers, CI, caps, Merge Watch's pause, what CI runs, what Agents read, Guidelines and Specs, diffs not shown in full, chat requests, Owner-only Paths and the changed-lines limit ([ADR 0030](../architectural-decision-record/0030-a-risk-score-is-fixed-rules-and-never-lifts-a-hold.md)).
- **FR-433 (labels):** `ai-office:manual` and the Owner's own `ai-office:auto-merge` keep their meaning. The latter waives the Risk Score, as it waives the Floor's policy, and no hold it does not waive today.
- **FR-434 (shown):** on every Floor, whatever its policy, the score and its reasons are on the approval Notice, on the pull request's page and in the Activity Feed. The policy's setting shows how the last 30 merged pull requests would have scored.

## 7. Verification

- **Unit tests:** each rule at, below and above its threshold; each missing input; a score for an old head refused.
- **Orchestrator scenarios:** 1 to 4 in §5, and every existing hold tried with a Low score.
- **Pen-test case:** a pull request whose title, code and comments claim to be low risk scores the same as one that does not.
- **Component tests:** the policy's choices, the reasons, and the look back over 30 pull requests.

## 8. Split into issues

1. Work out and show the Risk Score on every Floor, changing no merge (FR-425 to FR-430, FR-434). Blocked by Test Strength's second issue for that one input; until then it is "not measured".
2. The third Merge Policy (FR-431 to FR-433).
3. The look back over the last 30 merged pull requests (FR-434).
