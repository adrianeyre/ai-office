# Issue #243: Competing Attempts

Built to the [PRD](../product-requirements-document/competing-attempts.md)
(FR-637 to FR-648) and
[ADR 0038](../architectural-decision-record/0038-competing-attempts-are-judged-without-their-models-names.md).
Checked on 2026-12-27 with unit, scenario, database (Postgres 18), route and
component tests. In the scenarios Git is real, and the sandbox, the Models and
GitHub are fakes.

## Acceptance criteria

| | Criterion | Code | Tests |
|---|---|---|---|
| 1 | Points settled with the Owner in a PRD before code | The PRD and ADR 0038 (`08bda4f`) | None needed |
| 2 | Off by default; only large issues, or ones the Owner picks | `competes` in `competing-attempts/choose.ts`; `pickedByOwner` in `competing-attempts/competing-attempts.ts`; the `compete` label in `intake/intake.ts` | `choose.test.ts`; `scenario.test.ts`, "works an issue once: …" (off, small, not picked, labelled by someone else) and "has the issue the Owner labelled compete"; `intake.test.ts` |
| 3 | Two attempts by default, never more than three, within the caps | `competingAttemptsSettingsSchema` in `shared/src/competing-attempts.ts`; `shortOf` and `expected` in `competing-attempts.ts` | `shared/src/competing-attempts.test.ts`; `scenario.test.ts`, scenario 4 (Token Cap) and the Spend Cap; `competing-attempts/routes.test.ts` refuses 4 |
| 4 | Attempts that fail the tests are ruled out first | `tests.ts` (a fresh sandbox), `leftStanding` in `choose.ts` | `tests.test.ts`; `choose.test.ts`; `scenario.test.ts`, scenarios 2 and 3 |
| 5 | The reviewer who chooses is not told which Model wrote which | `choicePrompt` and `unsigned` in `choose.ts`; random letters in `competing-attempts.ts` | `scenario.test.ts`, "tells the reviewer who picks nothing of who wrote what"; `choose.test.ts`; `choose.pen-test.test.ts` |
| 6 | Only the winner becomes a pull request, and goes through every Stage | `coder/coder.ts` delivers the winner as it does any run | `scenario.test.ts`, scenario 1 (review, QA, docs, one branch pushed) and "does not compete again in the Review Loop" |
| 7 | The Owner sees each attempt, why the winner was chosen, and the combined cost | `views.ts`; `apps/server/src/competing-attempts/routes.ts`; `apps/web/src/competing-attempts-card.tsx` | `store.test.ts`; `routes.test.ts`; `competing-attempts-card.test.tsx` |

## The PRD's scenarios (§5)

All five are in `packages/orchestrator/src/competing-attempts/scenario.test.ts`,
named by number. For the restart, AI Office stops while an attempt is being
tested: its clone is deleted, the attempts are thrown away, and the issue is
worked again.

## Other requirements

- **All fail, or no answer (FR-642, FR-643):** `scenario.test.ts`.
- **The Scorecard (FR-646):** `scorecard.test.ts`, "counts a Competing Attempt
  that lost as lost, never as a failure"; its columns in
  `analytics-page.test.tsx`.
- **Events (FR-647):** `scenario.test.ts`; the events package's own tests.
- **Kept for 90 days (FR-645):** `retention.test.ts`; `store.test.ts`.
- **The setting** is exported and imported (`configuration.test.ts`) and can be
  put back (`put-back/routes.test.ts`).
- **The migration** `0024_competing_attempts.sql`: `migrations.test.ts` and
  `migrations-upgrade.test.ts`.

## Not verified

- **Real Models and a real Docker sandbox.** No attempt was made or tested with
  either.
- **Whether a Model recognises its own style.** ADR 0038 accepts that it may.
- **Failing-test counts from every test runner.** Vitest, Jest, pytest, Mocha,
  Playwright, Node, Cargo and Go are read, from sample output. Any other counts
  as "does not say", which ranks after those that do.
