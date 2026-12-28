# The Owner may answer from outside, and approve only signed in

Until now nothing that came back from a Connection was acted on, so a question from triage waited until the Owner opened AI Office and signed in. Often it needs three words. But a chat account or a phone can be lost, borrowed or taken over, and is a weaker proof of who is there than signing in. So **from a Linked Chat, or on a call AI Office placed, the Owner may ask for status, ask for work and answer questions. Approving a Plan, a merge, a production Deployment, a Release or a tool call, and changing a setting, needs a signed-in session.** ([Telegram](../product-requirements-document/telegram.md), FR-705 to FR-719; [Texts and calls](../product-requirements-document/texts-and-calls.md), FR-720 to FR-738.)

## Considered Options

- **Stay outbound only**: nothing new to defend, but work waits hours for a short answer, and an AI Office on a laptop cannot be reached from a phone at all.
- **Approvals too, with a second code**: quickest for the Owner, but whoever holds the phone would often hold the code, and an approval can put code in production.
- **Links that approve when opened**: one tap, but mail and chat apps open links by themselves, and a forwarded link would carry the approval with it.
- **Answers and requests, never approvals** (chosen).

## Consequences

- Whoever takes over the linked account can spend tokens within its limit, file issues on a Floor, read status, and mislead work with a false answer. They cannot get anything merged or deployed that would otherwise have waited for the Owner.
- On a Floor that merges automatically, a false answer can shape work that merges without the Owner. Its reviewers, QA, Owner-only Paths and Risk Score still apply. An Owner who minds should leave Telegram off, or set that Floor to send to them.
- A request from outside does not approve its own Plan, though the same words typed in AI Office do. It follows ADR 0018 instead.
- The code that takes messages in is given only what it may do, so what the Manager's Model makes of a message can never reach an approval.
- Connections still act on nothing sent back, the Linked Chat and AI Office's own calls apart. A reply to an email, a text or a Slack message is still ignored.
- Another chat app follows the same rule and needs no new ADR. Approving anything from outside needs one.
