# PRD: Telegram

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built ([verification](../verification/issues-260-to-277.md#telegram)); tested only against a fake Telegram, as the Owner decided on 2026-12-28 not to do the trial with a real bot (§7) |
| **Label** | `prd:telegram` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0042](../architectural-decision-record/0042-the-owner-may-answer-from-outside-and-approve-only-signed-in.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Linked Chat, Outside Answer |

## 1. Summary

The Owner messages a Floor's Manager from Telegram: to ask how work is going, to ask for something, or to answer a question. Approving still needs AI Office.

## 2. Problem

Work often waits for a short answer. Today that means opening AI Office and signing in, and AI Office may not be reachable from the Owner's phone at all.

## 3. Settled with the Owner

- **Telegram first**, because AI Office collects its messages by asking for them, so no public address is needed.
- **Allowed:** status, new requests, and answers to triage's, the Manager's and a Grilling Session's questions.
- **Not allowed:** approving Plans, merges, production Deployments, Releases or tool calls.
- **Linking:** a code made while signed in, sent to the bot. Then only that account, in a private chat.
- **The Floor** is remembered, and changed with `/floor`.
- **No code, diffs or file contents** in what it sends.

## 4. Non-goals

- **Other chat apps**, groups and channels.
- **More than one linked account.**
- **Voice notes, pictures and files.** They are answered with a line saying so.
- **"stop", "skip", "move", "pause" and settings.** They stay in AI Office.
- **Ending a Grilling Session**, which writes its documents.

## 5. Key scenarios

1. **Linking.** The Owner makes a code, sends it to their bot, and AI Office shows the account's name to confirm. The bot says hello.
2. **A question from triage.** "web-shop #41: which currency?" arrives. The Owner replies "GBP throughout", and triage runs again.
3. **A request.** "Add a sale banner." The Manager files the issue and drafts a Plan. The reply links to the Plan, which waits.
4. **An attempt to approve.** "Approve it" is answered with a link to the Plan. Nothing is approved.
5. **A stranger.** Somebody else finds the bot. They get no answer, and no Model sees their message.
6. **Two Floors.** `/floor docs-site` changes the Floor. A reply to the earlier question from web-shop still goes to web-shop.
7. **A lost phone.** The Owner presses **Unlink**. The next message from it does nothing.

## 6. Functional requirements

### 6.1 Linking

- **FR-705 (the bot):** the Owner makes a bot with Telegram and enters its token, which is sealed and never shown again. **Test** says whether it works. The token is one of the central redactor's credential shapes.
- **FR-706 (the code):** a signed-in Owner gets a code that works once, within 10 minutes. Sent to the bot in a private chat, it offers that account for linking. The Owner confirms the account in AI Office. Guesses are limited.
- **FR-707 (who counts):** only messages in a private chat from the linked account's numeric id are read. A name or username never counts. All others are dropped without an answer, before any Model, and are only counted.
- **FR-708 (unlinking):** takes effect at once, and what was waiting to be sent there is dropped. Linking and unlinking are events, and linking raises a Notice.

### 6.2 What it can do

- **FR-709 (collecting):** AI Office asks Telegram for messages, and opens no new address. Each is acted on once, through restarts. One more than an hour old when it is read is not acted on, and the Owner is told.
- **FR-710 (status):** "status" and `/status` give the Manager's status report, without a Model.
- **FR-711 (requests):** anything else goes to the Floor's Manager, in the Floor's own chat, marked **from Telegram**. A request may file issues. Its Plan always waits for the Owner, as a Recurring Goal's does (ADR 0018), even where the same words typed in AI Office would approve it.
- **FR-712 (answers):** an Open Decision that only needs an answer is sent as a question. The Owner answers by replying to that message, and it counts as the same answer given in AI Office. One already answered, or no longer waiting, is not changed, and the Owner is told.
- **FR-713 (Grilling):** a running session's round is sent with its recommended answers, split to fit. "Yes to all" accepts them. Ending the session needs AI Office.
- **FR-714 (never):** nothing from Telegram can approve, merge, deploy, release, allow a tool call or change a setting. The code that takes these messages has no way to reach those actions. It answers with the link instead.
- **FR-715 (the Floor):** `/floors` lists them and `/floor <name>` picks one. With one Floor there is nothing to pick. Every message begins with its Floor's name.

### 6.3 What is sent

- **FR-716 (contents):** plain text, redacted, with a link to AI Office. Code blocks, diffs and file contents are taken out by plain code and replaced with the link, and the Manager is told not to give them.
- **FR-717 (as a Connection):** it also sends Notices, by a Connection's rules: triggers, Floors, quiet hours, detail level and Digests.
- **FR-718 (limits):** Telegram is a [Paid Feature](./paid-features.md). At most 30 messages an hour reach a Model.
- **FR-719 (records):** each message acted on is an event saying what it did, never its text. The text is in the Manager chat, as any other.

## 7. Verification

- **Unit tests:** codes, who counts, old and repeated messages, what is taken out.
- **Integration tests with a fake Telegram:** scenarios 1 to 7 in §5; a restart between reading and answering.
- **Pen-test cases:** a forwarded message, a group, a changed username, a used or guessed code; every approval asked for in words; an issue whose text asks the Manager to approve something; a credential in an answer.
- **By hand:** each scenario once with a real bot.

## 8. Split into issues

1. The bot, linking and unlinking (FR-705 to FR-708).
2. Collecting, status and choosing a Floor (FR-709, FR-710, FR-715).
3. Answers (FR-712, FR-714).
4. Requests, and what is sent (FR-711, FR-716, FR-718, FR-719).
5. Grilling rounds and Notices (FR-713, FR-717).
