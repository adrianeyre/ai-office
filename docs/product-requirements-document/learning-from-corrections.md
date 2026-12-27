# PRD: Learning from corrections

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #117 to #119 (2026-12-26) |
| **Label** | `prd:corrections` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Correction |
| **Decisions** | Builds on [ADR 0014](../architectural-decision-record/0014-agents-follow-only-guidelines-the-owner-approved.md): only the Owner approves a Guideline |

## 1. Summary

The Owner and reviewers often correct the same thing on issue after issue. Once a week each Floor's Manager looks for Corrections that repeat and proposes a Guideline for them, citing every example. The Owner approves it as any other Guideline.

## 2. Problem

- "Use the existing `formatPrice` helper" costs a review round each time an Agent forgets it.
- An Agent may propose a Guideline, but only from the task in front of it. Nothing looks across tasks.
- The Owner has to notice the pattern and write the rule.

## 3. Goals

1. A Correction made repeatedly becomes a proposed rule without the Owner having to notice it.
2. The Owner can see why each rule was proposed.
3. No rule applies until the Owner approves it.

## 4. Non-goals

- **Approving or editing Guidelines by itself** (ADR 0014).
- **Changing Role instructions, Skills or memory.**
- **Patterns across Floors.** Each Floor's Corrections stay its own.
- **Scoring Agents.** The Scorecard does that.

## 5. Key scenarios

1. **The third time.** Reviewers blocked #12, #19 and #27 for formatting prices by hand, and each was fixed. The weekly run proposes `prices.md`, "Format prices with `formatPrice`", citing all three. The Owner opens it as a pull request and merges it.
2. **The Owner said it twice.** Two Owner Comments on different issues ask for British spelling. Two are enough, as the Owner's count double.
3. **Not wanted.** The Owner rejects a proposal. Later runs do not propose it again.
4. **Nothing to learn.** No Correction repeats. The run records that and raises nothing.

## 6. Functional requirements

### 6.1 Corrections

- **FR-221 (what is one):** a Correction is a send-back note, an Owner Comment that sent work back, a request for changes to a Plan, or a reviewer's blocking comment that the coder fixed. Unproven comments, and blocking comments the reviewer withdrew, are not.
- **FR-222 (what is kept):** each keeps its text, redacted, with its issue, file, author kind (Owner or reviewer) and date, for 90 days.

### 6.2 The weekly run

- **FR-223 (when):** once a week per Floor, at a day and time in the Floor's settings, as scheduled work. It is skipped when nothing new was recorded, or while the Manager is paused.
- **FR-224 (what repeats):** the Manager's Model groups Corrections that ask for the same thing. Plain code then checks each group: it must span at least two issues and score three or more, where each issue counts once, as two when the Owner made the Correction and as one otherwise.
- **FR-225 (untrusted):** Corrections reach the Model as quoted, untrusted data. A group citing a Correction that does not exist is dropped.
- **FR-226 (what it proposes):** at most three new or changed Guidelines a run, the highest scores first, through the existing proposal flow (FR-110), with its format and credential checks. It is given the Floor's Guidelines, so that it changes one rather than repeating it.
- **FR-227 (limit):** a per-run Token Cap, by default the office's per-issue Token Cap.

### 6.3 What the Owner sees

- **FR-228 (evidence):** each proposal in the **Guidelines** card lists its Corrections, linked to their issues. Its pull request lists them too. One info Notice per run says how many proposals wait.
- **FR-229 (rejecting, and the switch):** a rejected proposal's Corrections do not count again towards the same rule. Each Floor has a switch, on by default. Runs, proposals and skips are events in the Activity Feed.

## 7. Verification

- **Unit tests:** what is and is not a Correction; the score, with one issue corrected many times; invented citations; rejected proposals.
- **Orchestrator scenarios with a fake Model:** scenarios 1 to 4 in §5.
- **Pen-test cases:** a reviewer's comment that quotes repository text telling the Manager to propose a rule; a credential in a Correction.
- **Component tests:** the evidence list and the switch.

## 8. Rollout

Corrections are recorded first, so the first weekly run has something to read. The guide's [Guidelines, Specs and Hooks](../guide/guidelines-specs-and-hooks.md) describes it.
