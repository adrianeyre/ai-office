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
- **RE**: `e2e/tests/reaching-the-owner.spec.ts`, in a real browser, with axe
  in light and dark and at 360 px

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
| #261 AC5 | RE "Paid Features start off, and need a limit and what each depends on", which sets a limit, turns one on and turns all off by keyboard |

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
| #266 AC4 | **Not met in full.** The guide covers Telegram, but no scenario was done with a real bot: the Owner decided on 2026-12-28 not to open a Telegram account, and closed the issue |

## Texts and calls

Test files, for short:

- **CT**: `packages/communications/src/phone/phone.test.ts`, texts and calls
  against a fake Twilio, every case in memory and on PostgreSQL
- **CS**: `packages/orchestrator/src/outside/phone-scenario.test.ts`, a fake
  Twilio on one side and a Floor's real triage, Notices and GitHub on the
  other, in memory and on PostgreSQL
- **CP**: `apps/server/src/connections/phone-routes.pen-test.test.ts`, on
  the real app
- **CW**: `apps/web/src/phone-panel.test.tsx`
- **TP**: as for Telegram

| Criterion | Held by |
| --- | --- |
| #267 AC1 | CT "counts a number only once its code is entered, and keeps it sealed"; CP "is kept only as a slow hash, never logged or shown…"; CW "confirms a number with the code sent to it, and shows only its last three digits"; `apps/server/src/reseal.test.ts` |
| #267 AC2 | CT "counts a number only once…", "drops a code after ten minutes, or five wrong tries, and sends five an hour" |
| #267 AC3 | CT "texts a title, its Floor and a link, and logs what it cost"; its rules are every Connection's (`packages/communications/src/communications.test.ts`) |
| #267 AC4 | CT "sends no text with the switch off, at the monthly limit or past the day's number" |
| #267 AC5 | CT "texts a title…", "only tells without a public address…", for a call; CW "shows what a call cost" |
| #267 AC6 | PM, as for #260 AC7 |
| #268 AC1 | CT "rings for nothing until a kind is ticked"; CW "ticks nothing at first, and saves what may ring" |
| #268 AC2 | CT "rings after the wait, for what still waits, all in one call", "never rings in quiet hours, and rings when they end if it still waits", "follows the clocks when they change in quiet hours" |
| #268 AC3 | CT "counts second tries towards the day's calls", "sends no text with the switch off…" |
| #268 AC4 | CT "tries once more after five minutes, then never again for that Notice" |
| #268 AC5 | CT "only tells without a public address, by the Floor and the kind alone" |
| #269 AC1 | CP "refuses unsigned, altered, replayed and unknown requests alike, and reaches nothing", "refuses every request once the call has ended…", "stops listening to a sender…"; CT "is what Twilio's documentation gives for its example" |
| #269 AC2 | CP "is asked for before anything about the work is said" |
| #269 AC3 | CP "is kept only as a slow hash, never logged or shown, and refuses the obvious", "is changed only when signed in…" |
| #269 AC4 | CP "ends the call at the third wrong one, tells the Owner, and rings no more" |
| #269 AC5 | CP "a call from … only tells, by Floor and kind, and settings say why"; CT "needs a public HTTPS address" |
| #269 AC6 | CP |
| #270 AC1 | CT "asks after the PIN, reads the answer back and gives it on 1", "leaves a question on 3, on silence and on no key…" |
| #270 AC2 | CS "takes an answer by phone as the same answer AI Office would, marked and redacted" |
| #270 AC3 | CT "changes nothing that was answered meanwhile, and says so" |
| #270 AC4 | CT "tells of a question over 500 characters, and does not ask it" |
| #270 AC5 | CS "approves nothing, whatever is said or pressed for it"; TP |
| #271 AC1 | [Texts and calls](../guide/reaching-the-owner.md#texts-and-calls) |
| #271 AC2, AC3 | **Not met.** No text or call was tried through the real Twilio: the Owner decided on 2026-12-28 not to open an account, and closed the issue |

Also held: a question whose text carries call instructions is read out and
followed by nothing (CS "reads out call instructions in a question's text,
and follows none"), and a restart in the middle of a call carries it on (CT
"carries on with a call after a restart, and gives what was accepted once").

The Telegram and phone panels on their Connections: RE "Telegram and the
Owner's phone are set up on their Connections".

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
| #273 AC1 | DW "records, says so, and puts the words at the cursor without sending them", "replaces nothing: neither what is selected, nor what is written meanwhile"; DE "what is said goes in the box, by keyboard alone, and is not sent"; `apps/web/src/issues/issues-page.test.tsx` "puts what is said in the answer, and sends nothing itself" |
| #273 AC2 | DW "stops by itself at 5 minutes, and when the microphone is unplugged", "drops the recording when the Owner discards it, or leaves the page" |
| #273 AC3 | DW "tries again without speaking again, until the Owner discards it"; DE "a recording the Model failed on is tried again without speaking again" |
| #273 AC4 | DW "is hidden while something is missing, or the page is on plain http"; DC; DR "say what is missing, until a Model is chosen and it is turned on"; DE "its settings are in AI Settings, and over plain http they say why it is hidden" |
| #273 AC5 | DE, which uses the keyboard, measures the button and runs axe in light and dark; DW, what a screen reader is told |
| #273 AC6 | [The guide's Dictation section](../guide/reaching-the-owner.md#dictation) |

Scenario 2, a browser that refuses the microphone: DM "says what to do when
the browser gives no microphone"; DE "a browser that refuses the microphone
is told how to allow it".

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
