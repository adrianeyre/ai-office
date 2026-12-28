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

AI Office can text you, or ring you when something still waits. A call can
ask you a question and take your answer, so that the work goes on. It only
ever texts and rings one number: yours. **Nothing can be approved by phone.**
([ADR 0043](../architectural-decision-record/0043-ai-office-places-the-call-and-a-pin-comes-before-the-question.md))

### Setting it up

1. At [Twilio](https://www.twilio.com), open an account and buy a number
   that can send texts and place calls. A trial account can only reach
   numbers you have verified with Twilio.
2. **General Settings → Connections → Add a Connection → Texts and calls:
   Twilio**: paste the Account SID, the auth token and that number. The
   token is stored encrypted and never shown again.
3. Under **Your phone**, enter your own mobile number with its country, such
   as `+44…`, and press **Text me a code**. The number counts once you enter
   the code: it works for 10 minutes and five tries. From then on the page
   shows only the number's last three digits.
4. Enter the **price of a text** and of **a minute's call**, from Twilio's
   price list for your country, in US dollars. AI Office counts these first
   and corrects them once Twilio says what it charged.
5. Set a **Phone PIN** of 6 digits, if a call may ask you things. Obvious
   ones, such as 111111 and 123456, are refused.
6. **General Settings → Paid Features**: give Texts and Calls their shared
   monthly limit, and turn on either or both.
7. **Send test** sends one text. **Place a test call** rings you once, and
   checks your PIN if one is asked for.

### Texts

Texts follow the Connection's own rules: triggers, Floors, quiet hours and
detail level. Each has a title, its Floor and a link, and nothing more. You
cannot reply to one: AI Office takes no texts and no calls from anybody, as
a number is easily faked.

### When it rings

Nothing rings until you tick what may, under **Ring me for**:

| Kind | Rings for |
| --- | --- |
| Failed production Deployments | One that failed, was cancelled or whose end is not known |
| New Production Errors | A new error [Production Watch](after-the-release.md#production-watch) files. AI Office raises an action Notice for each while this is ticked and Calls are on |
| Questions that hold work up | Triage's and the Manager's questions about an issue. Grilling rounds are too long for a call |
| Every other action Notice | Anything else that needs you |

- **It waits first**: 15 minutes, or 0 to 240 as you set. What you deal with
  before then never rings.
- **Never in quiet hours**, even those that let action Notices through. What
  still waits when they end rings then.
- **At most 5 calls and 20 texts a day** at first. A second try counts. What
  is due at the same time shares one call.
- **Not answered, or no PIN entered**: it rings once more, 5 minutes later.
  Then that Notice never rings again.
- A Notice already over a day old when AI Office first sees that it may ring
  does not.

### What a call says

When AI Office has a public address and you have set a PIN, the call says
only **"This is AI Office. Please enter your PIN."** That is all that
voicemail, or anybody else who picks up, can hear. Three wrong PINs end the
call and put an action Notice on the Notice Board; it does not ring again.

After the PIN it names the Floor and the kind of each thing that waits, and
then asks each question:

1. It reads out the Floor's name and the question. Say your answer.
2. It reads back what it heard. Press **1** to give that answer, **2** to
   say it again, or **3** to leave it waiting. Nothing counts before 1.
3. Your answer counts as the same answer given in AI Office. The comment on
   GitHub says that it was given by phone. If the question was answered
   meanwhile, nothing is changed and the call says so.

A question over 500 characters is not read out: the call tells you to open
AI Office. A call lasts at most 5 minutes.

**Without a public HTTPS address** (`PUBLIC_URL`), or without a PIN, a call
only tells: it names the Floor and the kind of Notice, and hangs up. It asks
for no PIN, so voicemail may record that much. The page says which it is,
and why.

### What it cannot do

Approve a Plan, a merge, a deployment, a release or a tool call, or change a
setting. No key and no words do, and the part of AI Office that takes calls
has no way to. "Approve it", said on a call, is only ever the answer to the
question that was asked.

### What it costs, and what is kept

- Twilio charges you for the number each month, for each text, and for each
  minute of a call. It may charge separately for turning your speech into
  text; that is not in the price it gives for the call, so AI Office does not
  count it.
- **Texts and Calls stop at their monthly limit.** A call is counted as its
  full 5 minutes until Twilio gives its price, so one that could pass the
  limit is not placed. The code that confirms your number is the one text
  sent while Texts are off, as you ask for it yourself.
- **Show recent deliveries** has each text and call, what came of it and what
  it cost. It never has what was said, nor your PIN. AI Office asks Twilio
  for no recording, but Twilio carries the call, so it handles your PIN and
  your words. Use the PIN for nothing else.
- Twilio's requests are believed only when signed with your auth token, for a
  call that is going on, at an address made for that call alone. Changing the
  token at Twilio stops them until you connect the account again.

**If you lose your phone**, press **Remove it** under your number.

## Dictation

A microphone beside the boxes you write in turns what you say into text. It
is by the message box of a Manager chat, by your own answer to each question
of a Grilling Session, and by the answer to an Open Decision about an issue,
on the Manager Screen or the Issues page.

### Set it up

1. In **AI Settings → Dictation**, name the **Dictation Model**: one that
   turns speech into text, from an AI Account of yours. Suggestions show as
   you type.
2. The Model needs a price, so that its cost can be counted. Most suggested
   ones have one. For another, set it under **AI Settings → Model prices**: a
   price for tokens or for a **minute of audio**, 0 if it costs nothing.
3. In **General Settings → Paid Features**, turn **Dictation** on with a
   monthly limit. A Model billed by the minute needs a limit in money, since
   it may report no tokens.

These AI Accounts can turn speech into text: an API key of OpenRouter, Grok,
Gemini, Qwen or Z.ai (up to 30 seconds at a time), your own Ollama server, and
an OpenAI-compatible endpoint, which OpenAI's own API is. Coding plans and
subscriptions cannot.

### Use it

- **Press the microphone** and speak. The line under the box shows that it
  is recording, and for how long. Press the button again to stop. It stops
  by itself at 5 minutes.
- **Your words arrive at the cursor.** Nothing you wrote is replaced, and
  nothing is sent until you send it. A command such as `/goal` that you say
  is only text until then.
- **If the Model fails**, press **Try again**. You need not speak again. The
  recording is kept in the page until its text arrives, you discard it or you
  leave the page.
- **By keyboard**, the button is reached with Tab and pressed with Enter or
  Space. A screen reader says when recording starts and stops, and when the
  text has arrived.

### When there is no microphone

The button is hidden while something is missing, and **AI Settings →
Dictation** says what: no Model, no price, or Dictation turned off.

Browsers give a page the microphone only over **HTTPS**, or at `localhost` on
the computer AI Office runs on. At a plain `http://` address the button is
hidden, and the settings say why.

If the browser refuses the microphone, allow it in the browser's settings for
the site, from the icon beside the address. On a phone, check too that the
phone lets the browser use the microphone.

### What is kept

The recording goes to the Model's AI Provider and nowhere else. AI Office
keeps neither it nor its text: not on disk, in a log or in the request
history, even when bodies are kept. The history has the Model, how long the
audio was and what it cost. Each one counts as a call of the Floor's Manager
towards its Token Caps, Spend Caps and Dictation's own limit.

### For your own tools

`POST /v1/audio/transcriptions` on the AI Gateway takes OpenAI's request, so
a tool made for OpenAI can use it. A Gateway Key may use it only once you
tick **May turn speech into text** for it in **API Key Management**, which
asks for your password.

- The file is WAV, MP3, FLAC or Ogg, at most 10 minutes and 25 MB. What is
  not sound is refused.
- It answers in `json` or `text`, and does not stream.
- A tool's requests do not count towards Dictation's limit, but do count
  towards its Token Caps and your Spend Caps. A Model billed by the minute
  that reports no tokens counts towards Spend Caps only.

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

When Agents keep working something out the same way, the Manager proposes it
as a Skill: how to seed the test database, say, found afresh on issue after
issue. You open the proposal as a pull request or reject it
([PRD](../product-requirements-document/skill-proposals.md)).

**Turning it on** takes two switches, both off at first: **Skill Proposals**
in General Settings → Paid Features, with a monthly limit in tokens, and
**Floor Settings → Settings → Skill Proposals** (`skillProposals`) on each
Floor that wants it. While either is off nothing is read and no Model is
asked.

**When it runs.** On the day and at the time of
[Learning from Corrections](guidelines-specs-and-hooks.md#learning-from-corrections),
as a second part of that weekly run. Each part has its own switch, and its
own Token Cap a run (`skillProposalsTokenCap`; empty for the Office's daily
Token Cap), so neither stops the other.

**What it reads.** The Handoffs, and the commands Agents ran, on the Floor's
issues merged in the last 90 days: the newest 60 at most, redacted. An issue
whose merge was reverted, by Merge Watch or on GitHub, is left out. The
Manager's Model gets all of it, and the Floor's Skills, as quoted, untrusted
data.

Handoffs are always kept. Commands and merges are in the Activity Feed, so an
Office that [keeps it](running.md#retention) for less than 90 days is read only that
far back.

**What it proposes.** At most **one** Skill a run, the most repeated first.
AI Office checks what the Model answers itself:

- The same steps must have worked on at least **three different merged
  issues**, all of them among those it was given. Naming any other drops it.
- A reviewed Skill the repository has under `.agents/skills/` is changed
  rather than repeated. A Skill of the Office's, a built-in one, one in
  `.claude/skills/` or one still waiting for your review is never changed or
  replaced.
- It is one `SKILL.md` of at most 20,000 characters, with no scripts beside
  it.
- One that seems to hold a credential, that names an address none of its
  issues' commands used, or that asks for tools or runs a command as it is
  read, is dropped whole.

**What you decide.** The proposal waits in **Floor Settings → Skills**, with
links to the issues it came from and what it would add or change. One info
Notice says so.

- **Open as pull request** commits that one file on a branch of its own.
  AI Office never merges it, whatever the Floor's Merge Policy.
- **Once merged, still no Agent gets it.** Like any repository Skill it waits
  in the same card until you have read it and reviewed it, whoever merged it.
- **Reject** turns it down. Its issues never count towards that Skill again:
  it takes three new ones.

Each run, skip, failure, proposal and answer is in the Activity Feed
(`skill_proposal.*`), with the Skill's name and never its text. A run is
skipped when no issue was merged since the last one, while the Manager is
paused or has no Model, or once the monthly limit is reached.
