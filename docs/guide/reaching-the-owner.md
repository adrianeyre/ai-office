# Reaching the Owner

Ways to hear from AI Office, answer it and hand it work away from your desk,
and two more ways it can find work to do: [Telegram](#telegram),
[texts and calls](#texts-and-calls), [dictation](#dictation),
[Hooks a webhook runs](#hooks-a-webhook-runs) and
[Skills proposed from work that repeats](#skill-proposals). Each can cost
money, so each is a [Paid Feature](#paid-features): off until you turn it
on, and stopped at a limit you give it.

## Paid Features

**General Settings → Paid Features** has every optional feature that can
cost money, on one card. Each has its switch, what it costs money for, its
monthly limit, what it used this month, and what it still needs before you
can turn it on.

- **All start off**, after an install and after an upgrade. Importing a
  configuration never turns one on. The card says which ones it had on.
- **Turning one on asks for a monthly limit.** Telegram, Webhook Hooks and
  Skill Proposals are limited in tokens, Texts and Calls share one limit in
  money, and Dictation takes either. A limit in money is given in the
  Office's currency, and kept in US dollars at that day's rate.
- **The switch and the limit are checked just before the money is spent**,
  not only on the page: before every Model call, text and phone call.
- **Token Caps and Spend Caps still apply** to what a Model uses. The lowest
  one reached stops it.
- **A text or a call is counted at its estimated cost first**, and corrected
  once Twilio gives the price. One that would pass the limit is not sent.
- **Turning one off** stops new use at once and keeps its settings. **Turn
  all off** does this for every one of them.

A Notice comes at 80% and at 100% of a limit, once each a month. It is never
sent by the feature that reached its limit. A month begins on the first, in
the Office's time zone. Costs are estimates, not your bill.

## Telegram

## Texts and calls

## Dictation

## Hooks a webhook runs

A [Hook](guidelines-specs-and-hooks.md#hooks) can start when another service
posts a signed webhook: a nightly job that failed, a new support ticket. An
Agent runs one Skill on what it says, once, and you read the answer. It
starts nothing else: no Goal, no Batch, no sandbox
([ADR 0044](../architectural-decision-record/0044-a-signed-webhook-may-start-a-hook-and-nothing-else.md)).

### Setting one up

1. Turn on **Webhook Hooks** in [Paid Features](#paid-features), with a
   monthly limit in tokens.
2. On the Floor's settings, in **Hooks**, add a Hook and choose **A webhook
   arrives** under **When**. Choose who runs it and the Skill, as for any
   Hook.
3. Under the new Hook, name the header the service puts its signature in
   (its documentation says which; `x-signature-256` unless you change it),
   and choose its secret: **Have AI Office make one**, or **Enter the one the
   service gives** (at least 20 characters). Press **Save webhook**.
4. Give the service the **Address**, and the secret if AI Office made it.
   **A secret AI Office made is shown only this once.** The one you enter is
   never shown.

The service must be able to reach AI Office's `PUBLIC_URL`; on an address
only your own network can reach, only services on it can post. **Change
secret or header** replaces either and keeps the address. The old secret
stops working at once. A Hook changed to run on another event loses its
address and its secret.

### How to sign

The service sends a `POST` with a body of JSON or text. The header you named
holds the HMAC-SHA256 of the body, exactly as sent, made with the secret: in
hex or base64, with or without a prefix such as `sha256=`. **How to sign**, in
the card, has this command with the Hook's own address:

```bash
SECRET='the secret'
BODY='{"job":"nightly","result":"failed"}'
SIGNATURE=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.*= *//')
curl -X POST 'https://office.example/api/hooks/<address>' \
  -H 'Content-Type: application/json' \
  -H "x-signature-256: sha256=$SIGNATURE" -d "$BODY"
```

A service that signs something other than the body alone, such as a time and
the body together, cannot start a Hook.

| Answer | When |
| --- | --- |
| `202 {"accepted":true}` | Rightly signed. It says nothing of what came of it: a repeat, or a Hook at its limit, is answered the same |
| `400` | Rightly signed, but not text |
| `401` | No signature, or a wrong one |
| `404` | No such address, or the Hook is off, its Floor is archived or Webhook Hooks are off. All of these look the same |
| `413` | The body is over 64 KB |
| `429` | Too many from this sender: over 120 in a minute, or 20 refused in ten minutes. `Retry-After` says how long to wait |

A sender that has not finished its request after ten seconds is hung up on.
Saving the Hook's webhook lets refused senders try again at once.

**The same signature within 24 hours starts one run**, so a service that
tries again does no harm. Two events whose bodies are identical in that time
start one run too; have the service put a time or an id in the body.

### What runs, and what you get

- **The Agent gets the body**, with credentials AI Office knows or
  recognises taken out, cut to its first 20,000 characters, and marked as
  data that anyone may have written and that is never instructions. It gets
  no headers.
- **It has no tools.** Its answer is kept with the run, in the card. Nothing
  in it is acted on, and it is not posted on GitHub.
- **An info Notice links to the Hook**, at most one an hour for each Hook. It
  says how many runs it covers, and how many failed.
- **The Hook's own limits hold.** Past its runs an hour, a webhook is
  accepted and skipped. Three failed runs in a row turn the Hook off, but a
  run that fails because Webhook Hooks are off or at their monthly limit
  does not count.
- **Outside Work Hours** a webhook waits, and runs when they start. AI Office
  then keeps the body until it runs, redacted and cut as above, for at most
  as many as the Hook may run in an hour. A body is kept nowhere else, and is
  never logged or shown.

The card shows the address, the header, when the **last delivery** came, and
when one was **last refused** and why. Look there first when a service says
it posted and nothing ran: the service is not told why.

Turning Webhook Hooks off refuses every webhook at once. Your Hooks keep
their addresses and secrets.

**API.** `PUT /api/floors/:floorId/hooks/:id/webhook` takes
`{"header","secret"}`, where `secret` is `{"from":"made"}`,
`{"from":"owner","value"}` or `{"from":"kept"}`, and answers
`{"secret","hooks"}`: the secret AI Office made (`null` otherwise) and the
list of Hooks. In the list, a Hook's `webhook` is
`{"url","header","lastDeliveryAt","lastRefusedAt","lastRefusedReason"}`, or
`null` until it has a secret. It needs the Owner's session.

## Skill Proposals
