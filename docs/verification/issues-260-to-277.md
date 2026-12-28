# Issues #260 to #277: reaching the Owner

Paid Features, Telegram, texts and calls, dictation, Hooks a webhook runs
and Skill Proposals. Each acceptance criterion is named with the test that
holds it.

## Paid Features

Test files, for short:

- **PF**: `packages/orchestrator/src/paid-features/paid-features.test.ts`,
  every case in memory and on PostgreSQL
- **PG**: `packages/gateway/src/paid-features.test.ts`
- **PR**: `apps/server/src/paid-features/routes.test.ts`
- **PW**: `apps/web/src/paid-features-card.test.tsx`
- **PC**: `packages/orchestrator/src/configuration/configuration.test.ts`
- **PM**: `packages/db/src/migrations-upgrade.test.ts`

| Criterion | Held by |
| --- | --- |
| #260 AC1 | PF "start off, and show only what is built"; PM; PC "are exported as on, and never turned on by an import, which says which were" |
| #260 AC2 | PF "turn on only with a limit, in their own unit, once nothing is needed"; PR |
| #260 AC3 | PG "send nothing on for one that is off, while other work goes on"; PF "turned off between queueing and sending, send nothing, and keep their settings" |
| #260 AC4 | PG "stop at a Token Cap too, when that is the lower one", "stop within one call of the limit, however many are made at once" |
| #260 AC5 | PF "count an estimate first, and what it cost once that is known", "never pass the limit, however many are sent at once" |
| #260 AC6 | PF "turned off between queueing and sending, send nothing, and keep their settings" |
| #260 AC7 | PM, which applies the migration to an Office from before it and compares the result with `schema.sql` |
| #261 AC1 | PW "shows this month's use of a shared limit, and what it costs money for", "says what one still needs, and what an import had on" |
| #261 AC2 | PW "turns all off, and says so"; PR "turns one on with a limit, and all of them off" |
| #261 AC3 | PF, the `config.changed` events in "turn on only with a limit" |
| #261 AC4 | PF "tell the Owner at 80% and at 100%, once each a month", "link to the Connection of the feature that reached its limit, which is never sent it" |

## Telegram

## Texts and calls

## Dictation

## Webhook Hooks

## Skill Proposals

Test files, for short:

- **SR**: `packages/orchestrator/src/skill-proposals/run.test.ts`, every case
  in memory and on PostgreSQL, against a real Git remote
- **SG**: `packages/orchestrator/src/skill-proposals/groups.test.ts`
- **SP**: `packages/orchestrator/src/skill-proposals/skill-proposals.pen-test.test.ts`
- **SA**: `apps/server/src/skill-proposals/routes.test.ts`
- **SW**: `apps/web/src/floor-skills-card.test.tsx`
- **SF**: `apps/web/src/floors.test.tsx`
- **SE**: `e2e/tests/skill-proposals.spec.ts`
- **PM**: `packages/db/src/migrations-upgrade.test.ts`

What is kept (#276 AC1), from the code: Handoffs are rows of `handoffs`,
which neither Retention nor Storage deletes. The commands
(`sandbox.tool_call`) and the merges (`pull_request.merged`) are Activity
Feed events, kept 365 days by default. So 90 days of merges are there unless
the Owner keeps the Activity Feed for less, 30 days at the least, or deletes
history in Storage. Then a run reads as far back as is kept, as FR-757 says.

| Criterion | Held by |
| --- | --- |
| #276 AC1 | Above; SR "leaves out an issue whose merge was reverted, and one merged over 90 days ago" |
| #276 AC2 | SG "on three different issues it was given", "never on two, or with an invented or reverted issue among them"; SR scenarios 1 and 2 |
| #276 AC3 | SR scenario 3 |
| #276 AC4 | SG "drop one that names an address none of its issues' commands used"; SP "a credential in a command", "a Handoff that asks for a Skill sending secrets somewhere" |
| #276 AC5 | SR scenario 5, "stops at its own Token Cap", "runs with Learn from Corrections off"; SF "turns Skill Proposals on, off at first" |
| #276 AC6 | PM, which applies the migration to an Office from before it and compares the result with `schema.sql` |
| #277 AC1 | SR scenario 1; SW "shows a new one with the merged issues it came from, linked"; SE |
| #277 AC2 | SR scenario 1, which lists the commit's files; SP "stays open: the Merge Policy merges the issue's pull request and never the Skill's" |
| #277 AC3 | SR scenario 1; SP "reaches no Agent until the Owner has reviewed exactly those files" |
| #277 AC4 | SR scenario 4; SG "without the issues of an earlier proposal of the same Skill"; SA and SW, rejecting |
| #277 AC5 | [Skill Proposals](../guide/reaching-the-owner.md#skill-proposals) in the guide |
