# PRD: Paid Features

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built ([verification](../verification/issues-260-to-277.md#paid-features)) |
| **Label** | `prd:paid-features` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Paid Feature |

## 1. Summary

Every optional feature that can cost money has a switch and a limit, together on one card. All start off.

## 2. Problem

Texts, calls, dictation and extra Model calls each cost something. Spread over several pages, they are easy to leave on and hard to stop quickly.

## 3. Settled with the Owner

- **Every feature that costs money can be turned on and off.** Each starts off.
- **Each has a limit of its own.** Model use also counts towards the existing Token Caps and Spend Caps. Texts and calls share a monthly limit in money.
- **One card** shows them all, with this month's use and **Turn all off**.

## 4. Non-goals

- **Switches for what exists today.** Agents, Hooks and Recurring Goals keep their own.
- **Paying for, or topping up, any service.**
- **Matching a provider's bill exactly.** Costs are estimates, as they are for Spend Caps.

## 5. Key scenarios

1. **After an upgrade.** Nothing here is on, and nothing new is spent.
2. **Turning one on.** The Owner turns on **Texts** and is asked for a monthly limit first.
3. **The limit.** Texts and calls reach theirs. No more are sent, the Owner gets a Notice, and Notices still go to other Connections.
4. **Turn all off.** The Owner presses it. Nothing new starts. Turning one on again finds its settings as they were.

## 6. Functional requirements

- **FR-696 (which):** the Paid Features are **Telegram**, **Texts**, **Calls**, **Dictation**, **Webhook Hooks** and **Skill Proposals**. A later optional feature that can cost money joins them.
- **FR-697 (off at first):** each is off after an install and after an upgrade. A configuration import never turns one on. The card says which ones the import had on.
- **FR-698 (checked where it is spent):** the switch and the limit are checked just before each text, call or Model call, not only in the page.
- **FR-699 (limits):** turning one on asks for its limit. Telegram, Dictation, Webhook Hooks and Skill Proposals each have a monthly limit in tokens or, where a Model is billed by the minute, in money. Texts and Calls share one monthly limit in money.
- **FR-700 (the existing caps):** Model use also counts towards every Token Cap and Spend Cap that applies. The lowest one reached stops it.
- **FR-701 (an estimate first):** a text or call is counted at its estimated cost before it is sent, and corrected when the provider gives the price. One that would pass the limit is not sent. With no known price it is not sent, and the card asks for one.
- **FR-702 (turning off):** stops new use at once and keeps the settings. A text already sent stands. A call in progress ends after the sentence it is saying. **Turn all off** does this for every one.
- **FR-703 (the card):** in General Settings, each has its switch, what it costs money for, its limit, this month's use, and what it still needs before it can be turned on. A month begins on the first, in the Office's time zone.
- **FR-704 (events and Notices):** switches and limits are `config.changed` events. A Notice comes at 80% and at 100% of a limit, once each a month. Neither is sent by the feature that reached it.

## 7. Verification

- **Unit tests:** limits, estimates corrected later, a month's start through a clock change.
- **Integration tests:** scenarios 1 to 4 in §5; many texts at once at the limit; turned off between queueing and sending.
- **Component tests:** the card by keyboard, with axe, in light and dark, at 360 px.
- **Pen-test cases:** each feature's routes called directly while it is off.

## 8. Split into issues

1. Switches, limits and where they are checked (FR-696 to FR-702).
2. The card, its events and its Notices (FR-703, FR-704).

A feature's switch appears when that feature is built.
