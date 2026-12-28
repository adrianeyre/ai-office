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

## Skill Proposals
