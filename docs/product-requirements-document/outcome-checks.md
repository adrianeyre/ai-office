# PRD: Outcome Checks

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Agreed with the Owner, and built with issue #248 (2026-12-27) |
| **Label** | `prd:outcome-checks` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md), and [Later features](./later-features-waves-2-to-4.md), section 12 |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Outcome Check |

## 1. Summary

A Spec may say what it should change for people: one measure, a target and a date. After that date AI Office asks the Owner for the figures and says whether the target was met.

## 2. Problem

Work counts as finished when it merges, whether or not it helped anybody. Nobody goes back to look.

## 3. Settled with the Owner

- **The Owner enters the figures.** AI Office connects to no analytics service, so there is no new credential and nothing to misread.
- **When there is no figure to be had, the result is "can't tell".** So it is when the Owner does not answer in 14 days.
- **It is optional.** A Spec is complete without one.
- **It never says that the change was the cause**, only what the figure was.

## 4. Non-goals

- **Reading figures from another service.** It can be added later, with its own PRD.
- **Several measures for one Spec.**
- **Starting work.** A missed outcome is information.

No ADR is needed: it adds no permission, no connection and no way for work to start.

## 5. Key scenarios

1. **Met.** A Spec expects "checkouts finished, at least 60%, 14 days after it is live". Its last issue reaches production on 1 March. On 15 March a Notice asks for the figures. The Owner enters 52 before and 63 now. The result is met.
2. **Missed.** The Owner enters 55. The result is missed, with both figures. No issue is filed.
3. **Can't tell.** The Owner has no figure, and says so.
4. **No outcome.** A Spec without one is worked exactly as before.
5. **No Deployments.** AI Office cannot see when the work was live, so it asks the Owner to say when it is.

## 6. Functional requirements

- **FR-518 (optional):** a Spec's requirements may hold one expected outcome: what is measured, at least or at most, a target, an optional unit, and the number of days after it is live to look. The Owner may ask for one, change it or leave it out, and confirms it with the requirements. The Manager never insists on one.
- **FR-519 (when it is live):** the days count from when the last of the Spec's issues was live in production, by the Floor's Deployments. A rollback that takes any of them out before the date starts the count again. Without Deployments a Notice asks the Owner to say when it is live. The merge is never taken for it.
- **FR-520 (asking):** on the date one action Notice asks for the figure now and, if known, the one before.
- **FR-521 (the result):** met or missed is the figure against the target, by plain code. Can't tell is the Owner's answer, or none in 14 days. The result is shown with the figures.
- **FR-522 (no cause claimed):** every result says that the figure does not show what caused it.
- **FR-523 (starts nothing):** no result files an issue, starts work or counts on the Scorecard. A missed one is told to the Owner in an info Notice.
- **FR-524 (events):** starting the count, asking and the result are events in the Activity Feed.

## 7. Verification

- **Schema and session tests:** a Spec with an outcome, without one, and with half of one.
- **Orchestrator scenarios:** 1 to 5 in §5, a rollback before the date, no answer, and a restart.
- **Component tests:** the figures form and each result.

## 8. Split into issues

1. An expected outcome in a Spec (FR-518).
2. Count from when it is live (FR-519).
3. Ask, and work out the result (FR-520 to FR-524).

They were built together, under [#248](https://github.com/adrianeyre/ai-office/issues/248).
