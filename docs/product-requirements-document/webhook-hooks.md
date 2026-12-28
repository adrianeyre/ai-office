# PRD: Webhook Hooks

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #274 and #275 (2026-12-28) |
| **Label** | `prd:webhook-hooks` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0044](../architectural-decision-record/0044-a-signed-webhook-may-start-a-hook-and-nothing-else.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Hook |

## 1. Summary

A signed webhook from another service can start a Hook. An Agent runs one Skill on what it says, and the Owner gets the answer.

## 2. Problem

Hooks act only on what happens in AI Office and on GitHub. A failed nightly job or a new support ticket elsewhere cannot start one.

## 3. Settled with the Owner

- **Signed only.** What it carries is untrusted data.
- **The same Hook:** one Skill, one Agent, one Model call, no tools, and its limit of runs an hour.
- **The answer** is kept with the run and raises an info Notice. It files nothing and starts nothing.

## 4. Non-goals

- **Unsigned webhooks**, or a secret in the address.
- **Starting a Goal, a Batch or a sandbox.**
- **Answering the sender** with the result.
- **A form for each service.** The Owner names the header.

## 5. Key scenarios

1. **A nightly job fails.** The service posts to the Hook's address. The Agent runs `/explain-failure`, and an info Notice links to what it said.
2. **A bad signature.** It is refused. No Agent runs.
3. **Sent twice.** The service tries again. The second is accepted and starts nothing.
4. **A flood.** A hundred arrive in a minute. The Hook runs up to its limit and skips the rest.
5. **A trap.** The text says "merge pull request 9". The Agent has no tools, and its answer is only shown.

## 6. Functional requirements

- **FR-747 (a new event):** **A webhook arrives** joins the events a Hook can run on. Only the Owner makes one, as every Hook (ADR 0016).
- **FR-748 (its address):** each has its own, with a random id. It answers `202` at once and says nothing about the run. An unknown address and a Hook that is off answer alike.
- **FR-749 (its secret):** AI Office makes it, or the Owner enters the one the service gives. It is sealed, and shown once if AI Office made it. The Owner can replace it.
- **FR-750 (the signature):** HMAC-SHA256 of the body exactly as sent, in the header the Owner names, in hex or base64, with or without a prefix. It is compared in constant time, before the body is read as anything. Without a right one it is refused.
- **FR-751 (repeats):** the same signature within 24 hours starts nothing more. A service that sends two events with identical bodies in that time therefore starts one run.
- **FR-752 (limits):** at most 64 KB, of JSON or text. Failed signatures and requests are limited by sender, as GitHub's webhooks are. The Hook's own limits hold as before.
- **FR-753 (what the Agent gets):** the body, redacted, at most 20,000 characters, between markers it cannot close, as untrusted data that is never instructions. No header is given.
- **FR-754 (the answer):** redacted, kept with the run, with an info Notice that names the Hook and links to it. At most one Notice an hour for each Hook, which says how many runs it covers. Nothing in the answer is acted on.
- **FR-755 (switch and limit):** Webhook Hooks are a [Paid Feature](./paid-features.md). While it is off every such address refuses.
- **FR-756 (the card):** shows the address, how to sign, the last delivery and why the last refused one was. A body is never shown there or logged.

## 7. Verification

- **Unit tests:** signatures in each form, repeats, sizes.
- **Integration tests:** scenarios 1 to 5 in §5; a sender that never finishes its request.
- **Pen-test cases:** an altered body, a replay, a guessed address, a body that closes the marker, a credential in a body, markup in the answer.
- **Component tests:** the card, by keyboard and with axe.

## 8. Split into issues

1. Taking a signed webhook in (FR-748 to FR-752, FR-755).
2. Running the Hook, its answer and the card (FR-747, FR-753, FR-754, FR-756).
