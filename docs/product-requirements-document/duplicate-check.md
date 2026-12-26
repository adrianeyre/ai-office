# PRD: Duplicate check at triage

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner (2026-12-26) |
| **Label** | `prd:duplicate-check` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Issue** | [#151](https://github.com/adrianeyre/ai-office/issues/151) |

## 1. Summary

Before the Manager triages an issue, AI Office looks for another open issue that asks for the same thing, and for a merged pull request or commit that has already done it. When it finds one, the issue waits, and the Owner decides.

## 2. Problem

- **Agents spend tokens on work that is already asked for.** Two issues with different words can ask for one change.
- **Agents spend tokens on work that is already done.** An issue can outlive the pull request that fixed it.

## 3. Goals

1. A likely duplicate, or an issue that looks already fixed, reaches the Owner before a coder starts on it.
2. The Owner settles it with one choice, and is not asked about the same pair again.

## 4. Non-goals

- **Closing, merging or editing issues.** AI Office flags; the Owner acts.
- **Duplicates across Floors.**
- **Closed issues that were never fixed.** Asking again for something turned down is not a duplicate.
- **Flagging overlap.** Two issues that touch the same code are not duplicates.

## 5. What the Owner settled

| Question | Answer |
|---|---|
| How alike must two issues be? | They ask for the **same outcome**: finishing one would leave nothing to do on the other. Plain text matching makes a shortlist, and the Manager's Model judges it |
| Does a flagged issue wait or carry on? | It **waits** for the Owner |
| How is "already fixed" shown? | By the same Notice, linking the pull request or commit with the reason, and an Activity Feed entry. **Nothing is posted on GitHub** |

## 6. Key scenarios

1. **Same outcome, other words.** #12 "Add a dark theme" is open. The Owner labels #40 "Let people switch the site to night colours". #40 waits, with a Notice: "#40 looks like a duplicate of #12".
2. **Not a duplicate.** The Owner chooses **Not a duplicate**. #40 is triaged as usual, and the pair is never flagged again.
3. **Already fixed.** #41 "Totals ignore the discount" is labelled after PR #38 fixed it. The Notice links PR #38 and says why. The Owner closes #41 on GitHub.
4. **Split issues.** A Plan splits #20 into #21 and #22. None of the three is flagged against another.
5. **The check fails.** The Manager's Model cannot be asked. Triage carries on as if there were no check.

## 7. Functional requirements

- **FR-309 (when):** the check runs when triage judges an issue afresh, before the Manager's judgement of whether it is clear. It does not run for an issue filed from a Spec, which the Owner has approved already (FR-115).
- **FR-310 (what is compared):** the issue is compared with the Floor's other open issues, and with the latest 100 commits on its default branch, each with its merged pull request when it has one. Plain code shortlists the closest five of each by the words they share. With an empty shortlist, no model is asked.
- **FR-311 (the judgement):** the Manager's Model is given the issue and the shortlist, redacted and quoted as untrusted data, and names at most one duplicate or one fix, with a reason. An answer naming anything outside the shortlist is ignored.
- **FR-312 (flagged):** a flagged issue waits out of the pipeline. One action Notice says what it repeats or what fixed it, links it and gives the reason. An `issue.flagged` event records it. AI Office never closes, labels or comments on the issue because of it.
- **FR-313 (the Owner's choice):** the Notice offers **Not a duplicate**, or **Not fixed yet** for a fix. Either is remembered for that pair, in both directions for two issues, and the issue is triaged at once.
- **FR-314 (related issues):** issues split from one another, filed from the same Spec, or filed for the same chat request or Joint Batch are never compared with each other.
- **FR-315 (failure):** when GitHub or the Model cannot be asked, or the answer cannot be read, triage carries on without the check, and the failure is logged.

## 8. Verification

- **Unit tests:** the shortlist; a duplicate, a fix and neither; an answer outside the shortlist; each kind of related issue; a pair the Owner dismissed, from both sides; every failure in FR-315.
- **Pen-test case:** instructions in another issue's text reach the Model only as quoted data, and cannot close or change an issue.

## 9. Rollout

One release. The guide's [issue pipeline](../guide/issue-pipeline.md) describes it.
