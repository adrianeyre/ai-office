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
