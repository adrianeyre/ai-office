# PRD: Texts and calls

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built ([verification](../verification/issues-260-to-277.md#texts-and-calls)); tested only against a fake Twilio, as the Owner decided on 2026-12-28 not to do the trial on their phone (§7) |
| **Label** | `prd:texts-and-calls` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0042](../architectural-decision-record/0042-the-owner-may-answer-from-outside-and-approve-only-signed-in.md), [0043](../architectural-decision-record/0043-ai-office-places-the-call-and-a-pin-comes-before-the-question.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Outside Answer, Phone PIN |

## 1. Summary

AI Office texts the Owner, or rings them. A call can ask what is holding work up and take the answer, so that the work continues.

## 2. Problem

A push is easy to miss, and needs mobile data. An Agent's question can wait for hours when the Owner is away from a screen.

## 3. Settled with the Owner

- **Through the Owner's own Twilio account.** Texts are one-way.
- **When it rings:** only for the kinds the Owner ticks, all unticked at first, and only when still waiting after 15 minutes. Quiet hours and a daily limit apply.
- **Answers on a call:** AI Office places the call. The Owner enters a PIN, hears the question, answers, hears it back and presses 1.
- **Voicemail learns nothing.** Before the PIN, the call says only that it is AI Office.
- **No answer:** it tries once more, then the question waits as it does today.
- **Never an approval.** As for Telegram.
- **Without a public HTTPS address**, calls only tell.

## 4. Non-goals

- **Taking texts or calls from the Owner.** A sender's number can be faked.
- **Approving anything by phone.**
- **Grilling Sessions on a call.** Their rounds are too long.
- **Recording calls.**
- **A conversation.** It asks one question at a time, and no Model speaks.
- **Other telephone services**, or more than one number.

## 5. Key scenarios

1. **A text.** A production Deployment fails. The Owner gets "AI Office: Deployment failed on web-shop", with a link.
2. **An answered question.** Triage asks which currency. After 15 minutes the phone rings. The Owner enters the PIN, says "pounds throughout", hears it back and presses 1. Triage runs again.
3. **Misheard.** It reads back "hounds throughout". The Owner presses 2 and says it again.
4. **Voicemail.** It answers twice. The message says only that AI Office rang. The question waits.
5. **Somebody else picks up.** Three wrong PINs end the call. They have heard nothing about the work, and the Owner gets a Notice.
6. **Answered meanwhile.** The Owner answers in Telegram while the phone rings. The call says that nothing is waiting now.
7. **On a laptop.** There is no public address. The call gives the Floor and the kind of Notice, and asks for nothing.

## 6. Functional requirements

### 6.1 Setting up

- **FR-720 (Twilio):** the Owner enters an account, its secret and a number to send from. Secrets are sealed and never shown again. **Send a test** sends one text or places one call.
- **FR-721 (the Owner's number):** one mobile number, in international form. It counts only once the Owner has entered a code sent to it. It is shown with only its last three digits, and never logged.
- **FR-722 (the PIN):** 6 digits, kept only as a hash, changed only when signed in. Repeats and runs such as 111111 and 123456 are refused. Without one, calls only tell.

### 6.2 When

- **FR-723 (texts):** a Connection's rules apply: triggers, Floors, quiet hours and detail level. A text has no more than its title, Floor and link.
- **FR-724 (calls):** the Owner ticks the kinds that may ring. None is ticked at first; **failed production Deployments**, **new Production Errors** and **questions** are suggested.
- **FR-725 (the wait):** it rings when the Notice has waited 15 minutes, or what the Owner sets from 0 to 240. One dealt with before then never rings.
- **FR-726 (quiet hours):** none ring in them. One due then rings when they end, if it is still waiting.
- **FR-727 (how many):** at most 5 calls and 20 texts a day at first, which the Owner may change. A second try counts. Several things waiting share one call.
- **FR-728 (once more):** a call not answered, or ended before a PIN, is tried once more after 5 minutes. Then that Notice never rings again.

### 6.3 A call that asks

- **FR-729 (before the PIN):** it says "This is AI Office. Please enter your PIN." It names no Floor, repository or question.
- **FR-730 (a wrong PIN):** three end the call and raise an action Notice. It is not tried again.
- **FR-731 (asking):** it reads the Floor's name and the question. The Owner speaks. It reads back what it heard, with 1 to accept, 2 to say it again and 3 to leave it waiting. Nothing counts before 1.
- **FR-732 (which questions):** triage's and the Manager's, when they can be asked in 500 characters. A longer one is told, not asked.
- **FR-733 (the answer):** counts as the same answer given in AI Office, marked **by phone**, and is redacted. One no longer waiting is not changed.
- **FR-734 (never):** as FR-714. No key or word approves anything.

### 6.4 Keeping it safe

- **FR-735 (the way in):** Twilio's requests are believed only when signed by it, for a call AI Office placed that is still going on, at an address made for that call. All others are refused and reach nothing. Requests are limited, as GitHub's are.
- **FR-736 (without a public address):** AI Office checks that `PUBLIC_URL` is `https` and not internal before a call may ask. Otherwise the call names only the Floor and the kind of Notice, and the settings say why.
- **FR-737 (cost):** Texts and Calls are [Paid Features](./paid-features.md) that share a monthly limit. A call lasts at most 5 minutes.
- **FR-738 (records):** each text and call is in the Connection's log with its result and cost, never what was said or the PIN. AI Office asks for no recording.

## 7. Verification

- **Unit tests:** when it rings, with quiet hours, clock changes, limits and the second try; the PIN; reading back.
- **Integration tests with a fake Twilio:** scenarios 1 to 7 in §5; a repeated or late request; a restart in the middle of a call.
- **Pen-test cases:** an unsigned, altered or replayed request; another call's address; every approval asked for aloud; a question whose text carries call instructions; what is said before the PIN.
- **By hand:** scenarios 1, 2 and 4 on the Owner's own phone, from a public address.

## 8. Split into issues

1. Twilio, the Owner's number and texts (FR-720, FR-721, FR-723, FR-737, FR-738).
2. Calls that tell (FR-724 to FR-728).
3. The way in from Twilio, and the PIN (FR-722, FR-729, FR-730, FR-735, FR-736).
4. Calls that ask (FR-731 to FR-734).
5. The trial on the Owner's phone, and the guide.
