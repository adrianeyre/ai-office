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

Test files, for short:

- **DT**: `packages/gateway/src/transcription/transcription.test.ts`
- **DP**: `packages/gateway/src/transcription/transcription.pen-test.test.ts`
- **DA**: `packages/gateway/src/transcription/audio.test.ts`
- **DK**: `apps/server/src/gateway-keys/routes.test.ts`
- **DR**: `apps/server/src/dictation/routes.test.ts`
- **DS**: `apps/server/src/dictation/dictation.pen-test.test.ts`
- **DW**: `apps/web/src/dictation/dictation.test.tsx`
- **DM**: `apps/web/src/dictation/recorder.test.ts`
- **DC**: `apps/web/src/dictation/dictation-card.test.tsx`
- **DE**: `e2e/tests/dictation.spec.ts`, with a fake microphone at 360 px

AI Providers are faked throughout: none was called with a real key.

| Criterion | Held by |
| --- | --- |
| #272 AC1 | DT "takes OpenAI's request, and answers as OpenAI does", "asks each AI Provider in its own way" |
| #272 AC2 | DT "counts Dictation's to its limit, by the minute and in tokens", "stops at a Token Cap, an Agent's or an Owner tool's", "stops at a Spend Cap"; DR "comes back as text, as the Manager's call, in the history and counted (scenario 1)", "stops at Dictation's monthly limit" |
| #272 AC3 | DP "is not in the history, a log, a fixture or a temporary file, with bodies kept and every line logged"; DS "leaves nothing said in a log, an event or the history, answered or refused" |
| #272 AC4 | DP "is nobody without a key, nor with one the Owner did not allow", "is no Agent's sandbox, whatever it says it is for"; DK "lets a key turn speech into text only with a fresh proof of the Owner (Dictation PRD, FR-742)" |
| #272 AC5 | DP "is refused unsent when it is not audio, whatever it calls itself", "is refused unsent when it is longer than 10 minutes, though its header says it is short"; DA; DS "sends on nothing that is not a recording, or is too long or large" |
| #273 AC1 | DW "records, says so, and puts the words at the cursor without sending them", "replaces nothing: neither what is selected, nor what is written meanwhile"; DE "what is said goes in the box, by keyboard alone, and is not sent" |
| #273 AC2 | DW "stops by itself at 5 minutes, and when the microphone is unplugged", "drops the recording when the Owner discards it, or leaves the page" |
| #273 AC3 | DW "tries again without speaking again, until the Owner discards it"; DE "a recording the Model failed on is tried again without speaking again" |
| #273 AC4 | DW "is hidden while something is missing, or the page is on plain http"; DC; DR "say what is missing, until a Model is chosen and it is turned on"; DE "its settings are in AI Settings, and over plain http they say why it is hidden" |
| #273 AC5 | DE, which uses the keyboard, measures the button and runs axe in light and dark; DW, what a screen reader is told |
| #273 AC6 | [The guide's Dictation section](../guide/reaching-the-owner.md#dictation) |

Scenario 2, a browser that refuses the microphone: DM "says what to do when
the browser gives no microphone"; DE "a browser that refuses the microphone
is told how to allow it".

## Webhook Hooks

## Skill Proposals
