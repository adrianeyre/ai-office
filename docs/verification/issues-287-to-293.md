# Issues #287 to #293: The Issues page

[The PRD](../product-requirements-document/issues-page.md). Each acceptance
criterion is named with the test that holds it.

Test files, for short:

- **L**: `packages/orchestrator/src/issues/issues.test.ts`, each case in
  memory and on a real Postgres 18
- **S**: `packages/orchestrator/src/issues/issues.speed.test.ts`, on a real
  Postgres 18
- **WS**: `packages/orchestrator/src/issues/work-state.test.ts`
- **A**: `packages/orchestrator/src/assigned-agents/assigned-agents.test.ts`,
  each case in memory and on a real Postgres 18
- **H**: `packages/orchestrator/src/sandbox/hand-over.test.ts`, with real Git
- **B**: `packages/orchestrator/src/batches/batches.test.ts`
- **D**: `packages/orchestrator/src/manager/watchdog.test.ts`
- **K**: `packages/orchestrator/src/webhooks/webhooks.test.ts`
- **P**: `apps/server/src/issues/routes.pen-test.test.ts`
- **M**: `packages/db/src/migrations.test.ts` and
  `migrations-upgrade.test.ts`
- **W**: `apps/web/src/issues/issues-page.test.tsx`
- **U**: `apps/web/src/issues/in-use.test.ts`
- **MS**: `apps/web/src/manager-screen/manager-screen.test.tsx`
- **E**: `e2e/tests/issues.spec.ts`: the PRD's eight scenarios in a real
  browser, by keyboard alone and by touch at 360 px, and axe

## Criteria

| Criterion | Held by |
| --- | --- |
| #287 AC1 | L "lists every issue of the Floors in use, and no pull request" |
| #287 AC2, AC3 | L "gives each issue one Work State, marks the one worked on that needs the Owner, and says why one waits"; WS |
| #287 AC4 | WS, the four orders; L "sorts by a column within each group, and never across them" |
| #287 AC5 | L "searches number, title and description, and filters by each thing, over every issue" |
| #287 AC6 | L "reads what changed, and shows the last copy with its time while GitHub is down"; K; the copy is read every minute (`issues/copy.ts`) |
| #287 AC7 | S "answers within half a second with 10,000 issues" |
| #287 AC8 | L "redacts every text, again when a secret is new, and marks another person's issue"; P "answers another person's markup as plain text, marked as theirs, and never starts it" |
| #287 AC9, #291 AC10 | M |
| #288 AC1 | W "remembers the last Floor in this browser, and that it was All Floors"; E scenario 1 |
| #288 AC2 | W "opens All Floors on Working now, with the other groups folded and counted" |
| #288 AC3 | W "shows what a row has, and links only to what there is to open" |
| #288 AC4 | W "keeps the Floor, the search and the filters in its address, and clears them", "opens an address with its filters set"; E scenario 2 |
| #288 AC5 | W "shows more of a group, fifty at a time" |
| #288 AC6 | W "tells of the results and of an issue that changes group, and moves neither the focus nor its row" |
| #288 AC7 | W "offers New for the Floor shown, and asks which one on All Floors" |
| #288 AC8 | W "shows markup in a title as the text it is, and marks another person's issue"; E scenario 7 |
| #289 AC1 | W "opens at its own address with what happened, and gives the focus back"; E scenario 6 |
| #289 AC2, AC3 | L "shows one issue's links and its story, and whether Retention has deleted some" |
| #289 AC4 | W, the panel's tests; P "answers another person's markup as plain text…" |
| #290 AC1 | W "ticks those of one Floor, and opens Work on existing issues with them" |
| #290 AC2 | E scenario 7 |
| #290 AC3 | W "answers its questions with what was read of it, and says what is true now when that has changed"; the routes are those used elsewhere |
| #290 AC4 | L "refuses what was read before an issue changed, and says what is true now"; P "does nothing to an issue that changed since the page was read, on the routes elsewhere too" |
| #291 AC1 | A "waits for the one chosen while another is free, through a restart"; E scenario 3 |
| #291 AC2 | A "moves queued work to the one chosen, and brings it back to them from review and QA" |
| #291 AC3 | D "work the Owner chose an Agent for is tried again with them, and goes to the Owner after the third time" |
| #291 AC4 | A "asks the Owner once while the one chosen is away, and closes that when they are back", "keeps the work for one who has gone, and says who that was"; E scenario 5 |
| #291 AC5 | H, all; A "hands over work under way only once the Owner agrees, and changes nothing when it cannot be saved"; E scenario 4 |
| #291 AC6 | B "gives one issue of a Plan awaiting approval to the coder the Owner chose, and the Plan still waits" |
| #291 AC7 | A "starts nothing past the sandbox limit, Work Hours or the Headroom Check", and the Token Cap in "waits for the one chosen…"; reviews and the Merge Policy do not read the choice |
| #291 AC8 | P "refuses choosing without a session, or without its CSRF token", "refuses another Floor's Agent, a reviewer and the Manager", "chooses, says so in an event of the Owner's, and lets the Manager choose again" |
| #291 AC9 | The queue's, dispatch's and watchdog's tests from before, unchanged |
| #292 AC1, AC2 | A "offers the Stage's Agents, with who is free, and warns of a Size they do not take"; W "says who is free, how many wait, what to know and why not" |
| #292 AC3 | W "opens the summary for an issue not started, and changes nothing itself"; MS "opens the summary at once for issues given to a chosen Agent, and starts them with it" |
| #292 AC4 | W "confirms first while somebody works on it, and says it uses tokens"; E scenario 4 |
| #292 AC5 | W "gives several ticked to one Agent"; B "has the Agent named as issues are started work them all, one at a time" |
| #292 AC6 | W "is undone from the row"; E scenario 3 |
| #293 AC1 | E "the eight scenarios with a keyboard alone", "the eight scenarios fit, with targets a finger hits" |
| #293 AC2 | E "is accessible (light)", "is accessible (dark)" |
| #293 AC3 | W "tells of the results and of an issue that changes group, and moves neither the focus nor its row"; U |
| #293 AC4 | `apps/web/src/scene/wall-board-panel.test.tsx` and `office-view.test.tsx` for the wall board; E "is linked from the pages about a Floor's work, and links to Overview" for the rest |
| #293 AC5 | [The Issues page](../guide/web-app.md#the-issues-page), [The Assigned Agent](../guide/issue-pipeline.md#the-assigned-agent) and [Screenshots](../guide/screenshots.md) |
