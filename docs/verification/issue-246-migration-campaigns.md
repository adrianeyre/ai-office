# Issue #246: Migration Campaigns — verification

Built to its [PRD](../product-requirements-document/migration-campaigns.md), FR-561 to FR-573.

## What was built

- **The service:** `packages/orchestrator/src/campaigns/`: finding Places (`search.ts`), what it writes (`words.ts`), its records (`store.ts`) and moving a Campaign on (`campaigns.ts`).
- **The hold:** `MergeFlowOptions.ownerOnly` in `packages/orchestrator/src/merge/merge.ts`, which knows a sample by the Campaign's own record.
- **Around it:** migration `migration_campaigns`, routes in `apps/server/src/campaigns/`, the page and board at `/floors/<id>/campaigns`, and events.

## Acceptance criteria

"Scenarios" is `packages/orchestrator/src/campaigns/campaigns.test.ts`.

- [x] **AC1 (settled PRD first):** committed as `08bda4f`, before the code.
- [x] **AC2 (the Owner approves one sample first):** Scenarios: "makes a sample of 5, then 14 groups of up to 10" looks again with the sample's pull request open and finds nothing else begun; "makes another sample when the first failed". `packages/orchestrator/src/merge/merge.test.ts`: "sends the sample's pull request to the Owner on …, whatever its labels", on each Merge Policy, and "leaves a Campaign's later groups to the Merge Policy".
- [x] **AC3 (the rest follow it in small groups):** the same scenario: 143 files are a sample of 5 and 14 groups, one at a time, each with the sample's diff. It also runs on Postgres 18.
- [x] **AC4 (stops when two in a row fail):** Scenarios: "stops, tells the Owner, and goes on once resumed with new instructions", with a success between two failures first.
- [x] **AC5 (paused, resumed, and a restart loses nothing):** Scenarios: "finishes the group under way, and begins the next once resumed" and "carries on with the same group, filing none twice".
- [x] **AC6 (the board):** `apps/web/src/campaigns-page.test.tsx`: "shows what is done, under way and left, by group and file, with links".
- [x] **AC7 (the default branch works after each merge):** Scenarios: "must pass before the next group begins".

## Scenarios of the PRD

| §5 | Test |
|---|---|
| 1. Renaming an API | "makes a sample of 5, then 14 groups of up to 10" |
| 2. The sample is wrong | "starts nothing else while the Owner has it sent back" |
| 3. Two fail in a row | "stops, tells the Owner, and goes on once resumed with new instructions" |
| 4. Paused over a weekend | "finishes the group under way, and begins the next once resumed" |
| 5. A restart | "carries on with the same group, filing none twice" |
| 6. A broken default branch | "must pass before the next group begins" |

The pen-test case is `search.pen-test.test.ts`, with Git itself: a pattern written to run for ever is stopped, one whose repeats would take all the memory is refused, and neither a pattern nor a glob is read as an option. "moves each file to where it is now" covers counting again.

## Not checked

- A whole Campaign with a real coder on a real repository.
