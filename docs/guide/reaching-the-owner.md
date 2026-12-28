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

Message a Floor's Manager from Telegram: ask how work is going, ask for
something, or answer a question. **Approving still needs AI Office.** AI
Office asks Telegram for its messages, so this works from a laptop with no
public address.

### Setting it up

1. In Telegram, message `@BotFather`, send `/newbot`, and copy the token it
   gives you. Use a bot of its own: one that something else already
   collects from does not work.
2. **General Settings → Connections → Add a Connection → Telegram**, and
   paste the token. It is stored encrypted and never shown again. **Send
   test** says whether the token works.
3. Under **Your Telegram account**, press **Make a code** and send it to the
   bot in a private chat. It works once, for 10 minutes, and five wrong
   guesses end it.
4. The account that sent it shows on the same page. Check that it is you,
   and press **Yes, link this account**. The bot says hello, and a Notice
   says that an account was linked.
5. **General Settings → Paid Features**: give Telegram a monthly limit and
   turn it on.

Only that account is read, by its Telegram number and in its private chat.
Everybody else's messages, and any group's, are dropped without an answer
and before any Model, and the page says how many there were. A name or a
username never counts, as anyone can take one.

**If you lose your phone**, press **Unlink**. It takes effect at once: the
next message does nothing, and what waited to be sent there is dropped.

### What you can send

| You write | What happens |
| --- | --- |
| `status`, `/status` | The Manager's status report, without a Model |
| `/floors` | Your Floors, with the chosen one marked |
| `/floor docs-site` | You talk to that Floor's Manager from now on. With one Floor there is nothing to choose |
| A reply to a question | Your answer, on the Floor that asked, whichever is chosen now |
| `yes to all`, as a reply to a Grilling round | Every recommended answer is taken |
| Anything else | It goes to the Floor's Manager, in its chat, marked **from Telegram** |

A request may file issues. **Its Plan always waits for you in AI Office**,
even where the same words typed there would start the work, and even with
plan approval off. Nobody is hired, and nothing is researched, from
Telegram.

An answer counts as the same answer given in AI Office, and the comment on
GitHub says it came from Telegram. If the question was answered already, or
has changed, nothing is changed and the bot says so.

### What you cannot do from it

Approve a Plan, a merge, a deployment, a release or a tool call; stop, skip,
move, pause or resume; change a setting; or end a Grilling Session. Ask for
one and the bot sends the link to where you do it. The part of AI Office
that takes these messages has no way to do any of it, so no wording gets
around that, yours or an issue's.

Voice notes, pictures and files are not read, and a forwarded message is not
acted on. The bot says so.

### What it sends

It is a Connection, so it sends Notices, work complete and Digests by its
own rules: triggers, Floors, quiet hours and detail level. A Notice that is
only a question is sent as the question, for you to answer by replying. A
running Grilling Session's rounds are sent too, with their recommended
answers, by the rule for action Notices.

At **links only**, a Notice has no Floor name and no question, only its kind
and its link, as for every other Connection.

Telegram's servers carry all of this, so AI Office takes out what should not
go there. Code blocks, diffs and the contents of files are replaced with
**[code left out: see AI Office]**, credentials are redacted, and every
answer ends with a link. A long answer is split into at most five messages.

### Limits

- **Tokens**: Telegram's own monthly limit, and every Token Cap and Spend
  Cap that applies to the Manager. At its limit, `status`, `/floors` and
  Notices still work.
- **30 messages an hour** reach a Model.
- **One hour**: a message AI Office reads more than an hour after you sent
  it is not acted on, and it tells you. This happens after AI Office was off.
- **Restarts**: each message is acted on once. If AI Office restarted in the
  middle of one, it tells you, and does not do it again.

The activity feed has an event for each message, saying what it did and
never what it said. The words are in the Manager chat.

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
