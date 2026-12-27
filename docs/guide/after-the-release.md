# After the release

What AI Office does once a change is live: it files the errors people meet,
helps you let a risky change out a little at a time, and asks whether a
feature did what it was for. Each is off, or empty, until you use it, and
each is set up in **Floor Settings**. [Deployments](deployments.md) says how
a change gets there.

- [Production Watch](#production-watch)
- [Staged Rollouts](#staged-rollouts)
- [Outcome Checks](#outcome-checks)

## Production Watch

AI Office reads a Floor's [Sentry](https://sentry.io) project every five
minutes and files an issue for each new error
([PRD](../product-requirements-document/production-watch.md),
[ADR 0032](../architectural-decision-record/0032-production-errors-are-read-on-a-schedule-and-wait-for-the-owner.md)).

**Setting it up**, in the Floor's **Production Watch** card:

1. Give the organisation, the project, the environment and how many issues
   a day it may file (5 unless you say otherwise, at most 20). A Sentry of
   your own has its address there too; one inside your network must be
   allowed first
   ([ADR 0007](../architectural-decision-record/0007-owner-given-addresses-never-reach-internal-hosts.md)).
2. In Sentry, make a token with **event:read** and nothing more, and save it
   in the card. It is sealed, never shown again, and given to no Agent.
3. Choose **Test**.

The first reading files nothing: what is in Sentry already is where it starts
from.

**Each issue waits for you.** It is labelled `production-error`, never
`ai-office`, so no Agent sees it until you add that label. It says how often
the error happened, to how many people, where in your code, and which pull
requests may have caused it: those that went live in the
[Deployment](deployments.md) it was first seen in, or, on a Floor without
Deployments, those merged in the 24 hours before. They are suspicions.

**Personal data is taken out first.** Requests, users, cookies and local
variables are never kept, and addresses, numbers and tokens in what is left
are masked. More may be masked than has to be.

- An error that happens again adds to its issue's one comment, at most once
  an hour. One that comes back after its fix is live gets a new issue, linked
  to the old one.
- One resolved in Sentry closes its issue, unless you have labelled it
  `ai-office`: then it is only said there.
- When more errors are new than the day's limit allows, a Notice says how
  many wait. Those that happen most are filed first.
- When Sentry cannot be read three times in a row, a Notice says so. It never
  means that there are no errors.

**Saying what caused one:** choose the pull request in the card, or comment
`@ai-office caused by #31` on the issue (`@ai-office cause unknown` takes it
back). Only then does the [Scorecard](ai-gateway.md) count it for the Agent
and Model that wrote or reviewed it.

## Staged Rollouts

A risky change goes out behind a flag in your
[Unleash](https://www.getunleash.io), to a few people first
([PRD](../product-requirements-document/staged-rollouts.md),
[ADR 0035](../architectural-decision-record/0035-a-flag-changes-in-production-only-when-the-owner-approves-it.md)).
AI Office suggests when to widen it or turn it off. **The flag changes in
production only when you choose it.**

**Setting it up**, in the Floor's **Staged Rollouts** card:

1. Give your Unleash's address, the project, and the name of its production
   environment.
2. Save an Admin API token that may create and update flags in that project,
   and choose **Test**. A service account's token, for that project alone, is
   best. Only plain code uses it. No Agent, sandbox or prompt is given it, or
   Unleash's address.
3. Turn on [Production Watch](#production-watch). Its errors are the only
   figures AI Office has. Without it you can still widen and turn off, but AI
   Office always says that it cannot tell.

**Starting one:** give the flag's name, the steps (5%, 25%, 50% and 100%
unless you say otherwise), how long each lasts, and the issue whose work goes
behind it. A flag that Unleash does not have is made there, turned off. The
coder working that issue is told to put the change behind the flag. Your code
asks Unleash for the flag, never AI Office.

**What it suggests**, by plain code, every five minutes:

| It says | When |
| --- | --- |
| Turn it off? | At least 10 errors since the last change, and at least twice as many as in the same length of time before it. Said at once, whatever time is left |
| Widen it? | The step has lasted its time, and neither of the others is so |
| AI Office cannot tell | The step has lasted its time, but there were fewer than 10 errors in both lengths of time together, or Production Watch was off, failing or not reading for some of it |

You see both figures each time. They are all of the product's errors, so they
do not show that the flag caused them. A change that is slow or confusing, but
throws no error, is not noticed at all.

**Changing it:** choose **Widen** or **Turn off**, in the Notice or the card.
AI Office reads the flag first. If somebody has changed it in Unleash since
you were shown it, nothing changes, you are told, and it goes on from where
the flag is. It changes only the percentage of the flag's one gradual rollout,
and leaves constraints, segments and variants as they are. A flag with several
rules cannot have a Staged Rollout.

**At 100%** an issue is filed to take the flag out of the code, labelled
`flag-removal`. It waits until you label it `ai-office`. Archive the flag in
Unleash yourself once that is live.

**Stop following** leaves the flag as it is, and suggests nothing more.

## Outcome Checks

A [Spec](guidelines-specs-and-hooks.md) may say what it should change for
people: one measure, a target, and how many days after it is live to look
([PRD](../product-requirements-document/outcome-checks.md)). For example:
"Checkouts finished: at least 60%, 14 days after it is live".

- **It is optional.** The Manager may ask for one as you agree the
  requirements. Say that there is none and the Spec is complete without it.
  You confirm it with the requirements, and it is in `requirements.md`.
- **The days count from when it is live**, not from the merge: when the last
  of the Spec's issues is in production by the Floor's
  [Deployments](deployments.md). A rollback that takes any of them out before
  the date starts the count again. On a Floor without Deployments a Notice
  asks you to say when it is live. An issue closed without a merge is not
  waited for.
- **On the date a Notice asks you for the figure**, and the one before if you
  know it. Give them in the Floor's **Outcome Checks** card. AI Office
  connects to no analytics service.
- **The result** is the figure against the target: met or missed. It is
  "can't tell" when you say so, or do not answer in 14 days.
- **It never says that the change was the cause**, only what the figure was.
- **A missed one starts nothing.** You are told, no issue is filed, and no
  Scorecard counts it.
