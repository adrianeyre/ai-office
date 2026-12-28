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

Test files, for short:

- **WH**: `packages/orchestrator/src/hooks/webhooks.test.ts`, every case in
  memory and on PostgreSQL
- **WP**: `packages/orchestrator/src/hooks/webhooks.pen-test.test.ts`
- **WR**: `apps/server/src/hooks/webhook-routes.pen-test.test.ts`, on the
  real app
- **WS**: `packages/shared/src/hooks.test.ts`
- **WW**: `apps/web/src/hook-webhook.test.tsx`
- **WE**: `e2e/tests/webhook-hooks.spec.ts`
- **WC**: `packages/orchestrator/src/configuration/configuration.test.ts`

| Criterion | Held by |
| --- | --- |
| #274 AC1 | WH "a signature", each form; WR "rightly signed is answered 202…", "unsigned, wrongly signed, signed twice, altered or in another header is refused"; WS "names a header, in lower case, and where its secret comes from" |
| #274 AC2 | WR "is checked before its body is read as anything: broken JSON unsigned is only unsigned" |
| #274 AC3 | WH "starts nothing more for the same signature within 24 hours, however it is written", "starts one run of the same delivery sent twice at once" |
| #274 AC4 | WR "over 64 KB is refused, however well signed; 64 KB is not", "guessed at or forged too often is refused for a while, from that sender only", "in a flood is refused past the sender's bound, signed or not", "that never finishes is hung up on" |
| #274 AC5 | WR "to an unknown address, an off Hook, or while Webhook Hooks are off is answered alike"; WH "is the same as no address at all while it, its Floor or Webhook Hooks are off" |
| #274 AC6 | WP and WR |
| #274 AC7 | `packages/db/src/migrations-upgrade.test.ts`, which compares the migrated schema with `schema.sql` |
| #275 AC1 | WP "cannot close its markers, nor reach the instructions", "holding a credential gives the Model none of it, nor half of one at the cut", "is cut at 20,000 characters, saying so", "asks for a merge in vain: the run has no tools, and its answer is only kept" |
| #275 AC2 | WH "runs its Hook once for a right signature, and keeps the answer with one info Notice", "raises one Notice an hour at most, which says how many runs it covers" |
| #275 AC3 | WP "asks for a merge in vain: the run has no tools, and its answer is only kept" |
| #275 AC4 | WW; WE, with axe in light and dark, and at 360 px; WP "is in no event, no Notice and not in the card" |
| #275 AC5 | [Hooks a webhook runs](../guide/reaching-the-owner.md#hooks-a-webhook-runs) |

A configuration export holds no address and no secret, and an imported Hook
cannot be started until it is given one: WC "is exported without its address
or secret, and imported with neither, so nothing starts it".

## Skill Proposals
