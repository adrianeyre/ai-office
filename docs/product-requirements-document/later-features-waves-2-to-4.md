# Later features: waves 2 to 4

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Agreed in outline; each gets its own PRD before it is built. Built: 1, 2 and 8 |
| **Label** | `later-feature` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |

Fourteen features agreed alongside wave 1: the [Manager Screen](./manager-screen.md), [Test Strength](./test-strength.md), [Risk Score](./risk-score.md), [Deployments](./deployments.md), [Production Watch](./production-watch.md) and [Coder Trials](./coder-trials.md). The aim of them all is **the most work merged safely without the Owner**, in an app that is easy to use and understand.

Each entry has what is **settled** with the Owner and what is still **open**. The open points are settled in a Grilling Session and written into the feature's own PRD, with numbered requirements, before any code. Each has one GitHub issue until then.

**These hold for every feature here:**

- AI Office keeps one Owner, and approvals are made in AI Office, not from outside it. [ADR 0042](../architectural-decision-record/0042-the-owner-may-answer-from-outside-and-approve-only-signed-in.md) later let questions be answered from outside.
- Extra token use is chosen per Floor, within its Token Caps and Spend Caps.
- The Owner approves every production Deployment, rollback, flag change and dependency upgrade.
- No Agent holds a production credential.

## Wave 2: more trust, less waste

### 1. Regression budgets

Measures what a pull request does to bundle size, page speed and accessibility.

- **Settled:** it compares the pull request with the default branch, not with fixed targets. Page speed is measured several times, and only warns at first.
- **Built:** its open points were settled in its own PRD, [Regression Budgets](./regression-budgets.md).
- **Relies on:** Previews.

### 2. Flaky Test Quarantine

Tracks tests that pass and fail on the same commit.

- **Settled:** a flaky test blocks merges until the Owner approves its quarantine. AI Office proposes it with the evidence and files the fix. An Agent can never quarantine a test.
- **Built:** its open points were settled in its own PRD, [Flaky Test Quarantine](./flaky-test-quarantine.md).
- **Relies on:** Merge Watch.

### 3. Model recommendations

Suggests the cheapest Model that does the job, by Role and Size.

- **Settled:** it recommends, and the Owner approves. Each needs at least 20 finished issues of that Size behind it.
- **Open points:** settled in its own PRD, [Model recommendations](./model-recommendations.md).
- **Relies on:** the Scorecard and Coder Trials.

### 4. Bottleneck Report

Shows each week where issues wait and what rework costs.

- **Settled:** worked out from recorded events. It makes one suggestion, applied with a button and able to be Put back, and later says whether it helped.
- **Open points:** settled in its own PRD, [Bottleneck Report](./bottleneck-report.md).

### 5. Decisions on the phone

**Settled:** see [its PRD](./phone-decisions.md).

Makes the phone view a quick way to answer what is waiting.

- **Settled:** it covers decisions, the Manager Screen and progress, not settings. Notices link straight to the decision. The Owner signs in as usual, and Connections stay outbound only.
- **Open:** which decisions need the whole diff, and so a larger screen.
- **Relies on:** the Manager Screen.

## Wave 3: harder work, better understanding

### 6. Code Map

An index of a repository's symbols, what uses them and how they changed.

- **Settled:** built by parsing the code, with no Model and no outside service. TypeScript and JavaScript come first; other languages keep today's text matching.
- **Open points:** settled in its own PRD, [Code Map](./code-map.md).

### 7. Competing Attempts

Several Models try the same hard issue, and the best result goes on.

- **Settled:** for large issues or ones the Owner picks. Two attempts by default and three at most. Tests rule out failures, then a reviewer chooses without knowing which Model wrote which. Only the winner becomes a pull request.
- **Open points:** settled in its own PRD, [Competing Attempts](./competing-attempts.md).

### 8. Exploratory QA

An Agent uses a pull request's Preview as a careless or hostile person would.

- **Settled:** its findings wait for the Owner and do not block at first. Each needs steps that reproduced it twice. It uses only the Preview, never production.
- **Built:** its open points were settled in its own PRD, [Exploratory QA](./exploratory-qa.md).
- **Relies on:** Previews.

### 9. Dependency Upkeep

Groups upgrades, reads their changelogs and fixes what they break.

- **Settled:** one weekly pull request for each Floor. **The Owner merges every one**, because changes to `package.json` and lock files are never merged automatically.
- **Open points:** settled in its own PRD, [Dependency Upkeep](./dependency-upkeep.md).

### 10. Migration Campaigns

Makes one large change as many small pull requests.

- **Settled:** the Owner approves one sample pull request before the rest begin. The rest follow it in small groups, and stop when two in a row fail.
- **Open points:** settled in its own PRD, [Migration Campaigns](./migration-campaigns.md).
- **Relies on:** Code Map helps, but is not needed.

## Wave 4: wider reach

### 11. Staged rollouts

Puts a risky change behind a flag and widens it step by step.

- **Settled:** it works with a flag service the Owner already uses. AI Office suggests widening or turning off, and the Owner approves each production change.
- **Built with #247.** Settled in [its PRD](./staged-rollouts.md): Unleash comes first, and the figures are Production Watch's errors ([ADR 0035](../architectural-decision-record/0035-a-flag-changes-in-production-only-when-the-owner-approves-it.md)).
- **Relies on:** Deployments and Production Watch.

### 12. Outcome checks

A Spec says what it should change for people, and AI Office looks later.

- **Settled:** optional, with one measure, a target and a date. It reports met, missed or can't tell, and never says that the change was the cause.
- **Built with #248.** Settled in [its PRD](./outcome-checks.md): the Owner enters the figures, and the result is can't tell when there is none.
- **Relies on:** Deployments.

### 13. New product from an idea

**Settled:** see [its PRD](./new-product.md).

From a description to a working repository and Floor.

- **Settled:** the Owner creates the empty repository through a prepared GitHub link, so AI Office needs no permission to create one. AI Office then does the first Spec, the scaffold, a CI pull request and the Floor.
- **Open:** which kinds of product come first; how the GitHub App is given access to the new repository with the fewest steps.
- **Relies on:** the Manager Screen.

### 14. Remote sandbox runners

Runs sandboxes on several machines.

- **Settled:** only on machines the Owner has, each connecting outwards to AI Office. Linux first, then Macs for iOS work. Today's sandbox network limits hold there too ([ADR 0006](../architectural-decision-record/0006-each-sandbox-has-a-network-of-its-own.md), [ADR 0008](../architectural-decision-record/0008-sandboxes-reach-only-the-gateway-and-allowed-hosts.md)).
- **Open points:** settled in its own PRD, [Remote sandbox runners](./remote-runners.md).
