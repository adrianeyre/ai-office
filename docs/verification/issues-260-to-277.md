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
