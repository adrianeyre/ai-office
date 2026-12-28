# PRD: Dictation

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #272 and #273 (2026-12-28) |
| **Label** | `prd:dictation` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |

## 1. Summary

A microphone button in the Manager chat turns speech into text, which the Owner checks before sending.

## 2. Problem

Long answers, in a Grilling Session above all, are slow to type on a phone.

## 3. Settled with the Owner

- **Through the AI Gateway**, with a Model on one of the Owner's AI Accounts, so that caps and records apply. Not the browser's own speech recognition, which may send audio elsewhere.
- **Nothing is sent by speaking.** The text goes in the box.
- **The audio is deleted** once it is text.
- **With no Model for it**, the button is hidden and settings say why.

## 4. Non-goals

- **Spoken replies**, a wake word or a conversation.
- **Commands by voice.**
- **Voice notes in Telegram**, though they could use the same part later.
- **Keeping recordings.**

## 5. Key scenarios

1. **On a phone.** The Owner taps the microphone, speaks for a minute and taps again. The text appears where the cursor was. They correct a word and send it.
2. **Refused.** The browser is not allowed the microphone. The page says so and how to allow it. Typing works as before.
3. **It fails.** The Model does not answer. The Owner can try again without speaking again, until they leave the page.
4. **Not over HTTPS.** AI Office is open at a plain `http` address on the network. The button is hidden, and settings say that browsers need HTTPS or `localhost`.

## 6. Functional requirements

- **FR-739 (where):** in the Manager chat's box, Grilling Sessions included, and in the answers of an Open Decision.
- **FR-740 (recording):** starts and stops with the button or the keyboard, shows that it is on and for how long, and stops at 5 minutes. Leaving the page stops it and drops it.
- **FR-741 (the text):** goes in at the cursor and replaces nothing. It is never sent by itself, and a command in it does nothing until the Owner sends it.
- **FR-742 (the Gateway):** gains a transcription endpoint in OpenAI's format, for AI Accounts whose provider has such a Model. The Owner picks the Model. Gateway Keys may use it only when the Owner allows it.
- **FR-743 (counted):** each is a request in the history with its Model, length, tokens and cost. Dictation is a [Paid Feature](./paid-features.md). A Model with no known price is refused while a Spend Cap applies, as others are.
- **FR-744 (the audio):** is kept in memory only, never written to disk, logged or kept in the request history, and dropped once there is text or the request fails. The page keeps its copy for trying again.
- **FR-745 (hidden):** without a Model, over plain `http` other than `localhost`, or while it is off. Settings say which.
- **FR-746 (accessible):** starting, stopping and the text's arrival are announced. The target is at least 44 px. Nothing needs it, since typing always works.

## 7. Verification

- **Unit tests:** the endpoint for each provider that has one, sizes and lengths, cost.
- **Integration tests with a fake provider:** scenarios 1 to 4 in §5.
- **Pen-test cases:** a file that is not audio, one too long, a key not allowed it; recordings searched for on disk, in logs and in the history.
- **Browser tests:** with a fake microphone, at 360 px, with axe.

## 8. Split into issues

1. The Gateway's transcription endpoint (FR-742 to FR-744).
2. The button (FR-739 to FR-741, FR-745, FR-746).
