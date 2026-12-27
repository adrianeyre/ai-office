# PRD: Bottleneck Report

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #240 (2026-12-27) |
| **Label** | `prd:bottleneck-report` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Bottleneck Report |

## 1. Summary

Each week, a Floor's report shows where its issues waited and what rework cost. It makes at most one suggestion, and later says whether it helped.

## 2. Problem

The Owner sees that issues are slow, but not whether they wait for a coder, a reviewer or themselves, or how much goes on rework.

## 3. Settled with the Owner

- **Settings it may suggest:** work in progress limits, the number of Agents for a Role, the Sizes an Agent takes, and the Round Cap.
- **When a change is judged:** after two full weeks with at least 10 finished issues before and 10 after. After six weeks without them, it says that it cannot tell.
- **At most one suggestion a week**, applied with a button and able to be Put back.

## 4. Non-goals

- **Applying a suggestion by itself.**
- **Asking a Model why work is slow.** Every figure is a sum over recorded events.
- **Judging Agents.** The [Scorecard](./scorecards.md) does that.

## 5. Key scenarios

1. **Waiting for QA.** Issues waited 9 hours for QA and were tested in 20 minutes. The report suggests a second QA Agent. The Owner applies it.
2. **It helped.** Two weeks later, waiting for QA fell from 9 hours to 2. The report says so.
3. **Can't tell.** After six weeks only 6 issues have finished. The report says that it cannot tell.
4. **A quiet week.** Two issues finished. The report says that there was too little work to compare, and suggests nothing.
5. **Waiting for the Owner.** Most of the time was spent waiting for approval. No setting would change that, so the report says it and suggests nothing.

## 6. Functional requirements

- **FR-616 (the week):** each Monday, in the Office's time zone, AI Office writes a report for each Floor in use on the week before. One is written once, even after a restart.
- **FR-617 (time in each Stage):** for issues finished that week, the median and total time spent working and waiting in each Stage, and waiting for the Owner. Working is while an Agent holds the issue. Finished is merged or closed. Waiting to be merged is shown on its own.
- **FR-618 (rework):** the rounds after the first, in review, QA and design, with their tokens and estimated cost.
- **FR-619 (from events):** figures come only from recorded events and Gateway requests. No Model is asked. Time that no event explains is shown as unknown.
- **FR-620 (too little work):** with fewer than 5 finished issues the report says that there was too little work, and makes no suggestion.
- **FR-621 (one suggestion):** at most one a week, for where issues waited longest, and only when that is at least a quarter of all their time. It is one of: raise a work in progress limit, add an Agent to a Role, let an Agent take another Size, or change the Round Cap. It gives the figures behind it. Waiting for review, to be merged, or for the Owner's answer gets no suggestion. A review starts whatever the limits and needs every required reviewer, so a second reviewer would not shorten it. Only issues waiting at the Round Cap have a setting that would.
- **FR-622 (one at a time):** no new suggestion is made while an applied one is waiting to be judged.
- **FR-623 (applying):** a button applies it after the Owner confirms. It is refused if the setting has changed since. It can be Put back.
- **FR-624 (judging):** once two full weeks have passed with at least 10 finished issues before and 10 after, the next report compares the median waiting it aimed at, or the mean when most issues did not wait there. Before is the two weeks before it was applied, or up to six when those have too few. After is only issues that began since. A fall of at least 20% helped, a rise of at least 20% made it worse, and anything between made no clear difference. After six weeks without enough issues, or if it was Put back or changed again, it says that it cannot tell.
- **FR-625 (events and Notices):** a report raises an info Notice. Writing one and applying a suggestion are events in the Activity Feed.
- **FR-626 (kept):** reports are kept until their Floor is deleted.

## 7. Verification

- **Unit tests:** time in each Stage from a list of events, including gaps and issues sent back; every kind of suggestion; every way a change is judged.
- **Orchestrator scenarios:** 1 to 5 in §5, and a restart on a Monday.
- **Component tests:** a report, a suggestion being applied, and a quiet week.

## 8. Split into issues

1. Work out a week from events (FR-616 to FR-620, FR-626).
2. Suggest, apply and judge (FR-621 to FR-625).
