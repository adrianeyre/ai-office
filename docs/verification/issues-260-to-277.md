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

Test files, for short:

- **TT**: `packages/communications/src/telegram/telegram.test.ts`, the
  Linked Chat against a fake Telegram, every case in memory and on
  PostgreSQL
- **TC**: `packages/communications/src/telegram/contents.test.ts`
- **TS**: `packages/orchestrator/src/outside/telegram-scenario.test.ts`, a
  fake Telegram on one side and a Floor's real chat, triage, Notices and
  Batches on the other, in memory and on PostgreSQL
- **TP**: `packages/orchestrator/src/outside/outside.pen-test.test.ts`
- **TN**: `packages/orchestrator/src/outside/needs-office.test.ts`
- **TR**: `packages/orchestrator/src/manager/requests-scenario.test.ts`
- **TW**: `apps/web/src/telegram-link.test.tsx`

| Criterion | Held by |
| --- | --- |
| #262 AC1 | TT "tests the token, linked or not, and never repeats it"; `packages/shared/src/redact.test.ts` "a Telegram bot token"; `apps/server/src/reseal.test.ts` |
| #262 AC2 | TT "takes a code once, within ten minutes, and drops it after five wrong guesses" |
| #262 AC3 | TT "links the account that sent the code only once the Owner confirms it, and says hello"; TW |
| #262 AC4 | TT "reads nobody but the linked account in its private chat: not a name, a group or a bot" |
| #262 AC5 | TT "does nothing from the moment it is unlinked, and drops what waited to be sent" |
| #262 AC6 | PM, as for #260 AC7 |
| #263 AC1 | The bot's messages are asked for (`packages/communications/src/telegram-api.ts`); `apps/server/src/auth/route-access.pen-test.test.ts` lists every address reached without a session, and Telegram adds none |
| #263 AC2 | TT "acts on each message once, though Telegram gives it again", "tells the Owner of what a restart cut short, and does not do it again", "acts after a restart on what was read and not yet taken" |
| #263 AC2, over an hour | TT "does not act on a message over an hour old, and says so once" |
| #263 AC3 | TS "gives a status report without a Model, and says in its events only what was done" |
| #263 AC4 | TT "answers status and Floors without the Manager, and remembers the Floor"; TC "begins every message with its Floor's name, and ends with the link" |
| #264 AC1 | TS "sends triage's question, and takes the reply as the same answer AI Office would"; TT "answers the question a message replies to, on the Floor that asked it, whichever is chosen" |
| #264 AC2 | The same two, whose second reply changes nothing |
| #264 AC3 | TP |
| #264 AC4 | TS "approves nothing, whatever is asked, and answers with where to do it", "is not talked into approving by an issue's text, or by a Manager who says it did"; TN |
| #265 AC1, AC2 | TR "a request from Telegram becomes issues whose Plan always waits, marked, with nobody hired and nothing researched" |
| #265 AC3 | TC "taking code out of what is sent"; TT "takes code and credentials out of what a Manager answers" |
| #265 AC4 | TT "stops at its limit and at thirty an hour, and still gives the status", "collects nothing, and sends nothing, while it is turned off" |
| #265 AC5 | TS "gives a status report without a Model, and says in its events only what was done" |
| #266 AC1 | TS "sends a round with its recommended answers, and takes yes to all"; TC "splitting to fit" |
| #266 AC2 | The same, in which asking to end the session leaves it running |
| #266 AC3 | It is a Connection, so `packages/communications/src/communications.test.ts` and `digests.test.ts` hold its triggers, Floors, quiet hours, detail level and Digests; the guide's Telegram section |
| #266 AC4 | **Not done.** Each scenario once with a real bot needs the Owner's own Telegram account |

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
