# Issue #240: Bottleneck Report — verification

Built from [its PRD](../product-requirements-document/bottleneck-report.md)
(FR-616 to FR-626), whose points the Owner settled before any code.

## Acceptance criteria

| Criterion | Code | Tests |
|---|---|---|
| Points settled in a PRD with numbered requirements before code | The PRD, committed in `08bda4f` | – |
| Time working and waiting in each Stage, and what rework cost | `packages/orchestrator/src/bottleneck-reports/course.ts` and `week.ts`; `apps/web/src/bottleneck-reports-card.tsx` | `figures.test.ts`; "counts a send-back as rework, with its rounds, tokens and cost"; card test "shows where issues waited and worked, …" |
| Figures from recorded events, no Model asked | `course.ts` reads events. `issueUsageBetween` (`packages/gateway/src/history/store.ts`) sums Gateway requests. The service is given no way to ask a Model | `figures.test.ts` ("says unknown for time no event explains, …"); `history.test.ts` |
| At most one suggestion a week, applied with a button, able to be Put back | `suggest.ts` gives one or none; unique index on Floor and week; `apps/server/src/bottleneck-reports/routes.ts`; settings go back through `POST /api/events/:eventId/put-back` | Scenarios 1 and 5; "applying a setting"; `routes.test.ts`; card tests for applying and putting back |
| A later report says whether it helped, or that it cannot tell | `judge.ts`; `verdictOn` in `bottleneck-reports.ts` | Scenarios 2 and 3; "cannot tell of one that was changed and changed back"; `figures.test.ts` |
| A week with too little work says so | `tooFewIssues` in `week.ts` | Scenario 4; card test "says that a quiet week had too little work, …" |

The scenario tests are in
`packages/orchestrator/src/bottleneck-reports/bottleneck-reports.test.ts`.
Scenarios 1 and 2 also run against Postgres. A restart is tested by "writes a
week's report once, across restarts, and later when it was not running on
Monday".

## Changed from the PRD as first settled

- **Scenarios 1 and 2 are about QA, not review.** AI Office starts a review
  round whatever the limits, and each round needs every required reviewer. A
  second reviewer would add work and shorten nothing, so none is suggested.
- **Putting back an added Agent** removes it, from the report. The Activity
  Feed's Put back covers settings only.

## Checks

- `pnpm typecheck`: passes in every package.
- ESLint and Prettier on every changed file: no problems.
- Vitest, with the migration numbered `0019`: the report's own tests, the
  database, events, shared, Gateway history, Activity Feed, Put back and app
  tests passed (80 files, 1,511 tests).
- With it numbered `0020`: the orchestrator's report tests still pass, and in
  `packages/db` 48 pass and 1 fails ("is one unbroken chain from its
  baseline"), as explained below.
- The full suite was not run.

## Not verified

- Nobody has looked at the card in a browser, or run the report on a real
  Floor's history.
- **The migration's number.** It is `0021` as merged, after `main`'s `0019` and Coder Trials.
  On this branch alone the chain has a gap, so its test fails until both are
  merged and the hashes in `0021` are worked out again.
