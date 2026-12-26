# Later features

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Agreed in outline; each gets its own PRD before it is built |
| **Label** | `later-feature` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |

Ten features agreed alongside the first wave ([Merge Watch](./merge-watch.md), [Undo a settings change](./undo-a-settings-change.md), [Learning from corrections](./learning-from-corrections.md), [Capacity and forecasts](./capacity-and-forecasts.md), [Seeing the change](./seeing-the-change.md) and [Backups](./backups.md)), to be built after it.

Each entry has what is **settled** with the Owner and what is still **open**. The open points are settled in a Grilling Session, and written into the feature's own PRD with numbered requirements, before any code. The first wave will change some of the code these rely on, so nothing here is more detailed than was decided.

## 1. Security alerts

Turns GitHub's dependency and code-scanning alerts on a Floor's repository into issues.

- **Settled:** the most severe come first. The issues wait for the Owner to hand them over, as a Sweep's do.
- **Open:** which severities are filed by default; how alerts are grouped into issues; what happens when an alert closes on GitHub. Reading alerts needs further GitHub App permissions, which should be optional.

## 2. Request inbox

Lets issues opened by other people reach Agents once the Owner has adopted them.

- **Settled:** they wait in an inbox. The Owner reads one and adopts it in their own wording, and Agents see only that wording.
- **Open:** whether adopting changes the original issue or files a new one; what the reporter is told; how to dismiss several at once. The rule that Agents work only the Owner's text (H10) stands, and any change to it needs an ADR.

## 3. Office search

One search box and keyboard shortcut for issues, chats, Plans, Notices, Guidelines and settings on every Floor.

- **Settled:** its scope, above.
- **Open:** how results are ranked; whether archived Floors are included; which keyboard shortcut. Results must hold nothing the redactor would hide.

## 4. Reviewer trials

Runs a reviewer Model over past pull requests whose bugs are known, and scores what it catches, what it wrongly blocks and what it costs.

- **Settled:** it comes after Merge Watch, whose confirmed breaks supply known bugs.
- **Open:** how many known bugs make a fair trial; whether the Owner can add their own; a trial's token limit. A trial posts nothing on GitHub and does not count on the Scorecard.

## 5. Outside tools for Agents

Connects MCP servers, such as a documentation or design tool, to Agents.

- **Settled:** each tool is set to allow, ask or off per Agent. It gets a session of its own, because it reopens the decisions on what a sandbox reaches (ADR 0008).
- **Open:** where the servers run; how their credentials stay out of sandboxes; how long an Agent waits on "ask"; how a tool's answers are treated as untrusted. It needs an ADR.

## 6. Releases

"Release `web-shop`" in the Manager chat.

- **Settled:** the Manager proposes a version and notes from what has merged since the last release. Nothing is tagged until the Owner approves.
- **Open:** how the version is chosen; what happens on a repository that already releases from CI; whether a broken default branch stops a release.

## 7. Passkey sign-in

Signing in with a fingerprint, face or security key.

- **Settled:** it joins passwords, API keys and authenticator codes.
- **Open:** whether a passkey replaces the second factor; whether password sign-in can be turned off, and how the Owner then recovers access; what happens when AI Office's address changes.

## 8. Duplicate check at triage

> Settled in full in its own PRD, [Duplicate check](./duplicate-check.md).

Flags an issue that repeats an open one, or looks already fixed, before an Agent spends tokens on it.

- **Settled:** it runs at triage and flags; the Owner decides.
- **Open:** how alike two issues must be; whether a flagged issue waits or carries on; how "already fixed" is shown.

## 9. Skill history and updates

> Settled in full in its own PRD, [Skill history and updates](./skill-history.md).

Keeps each Skill's past versions, and shows what has changed at its source before updating.

- **Settled:** the Owner can go back to an earlier version, and sees the difference before updating. An updated Skill waits for review as an imported one does (FR-76).
- **Open:** how many versions are kept; how often sources are checked; what happens to a Skill the Owner has edited since importing it.

## 10. Cross-repository Batches

> Settled in full in its own PRD, [Joint Batches](./joint-batches.md), with [ADR 0027](../architectural-decision-record/0027-a-joint-batch-links-one-batch-per-floor.md).

One Goal worked across several Floors, such as an API and the web app that uses it.

- **Settled:**
  - **A Joint Batch** is an ordinary Batch on each Floor, linked by one combined Plan with dependencies between them. Every issue still belongs to one Floor, and keeps that Floor's Agents, caps, Guidelines and Merge Policy.
  - **Planning:** the Manager of the Floor where the Goal is typed leads, with read-only access to only the other Floors the Goal names. Each other Floor's Manager checks its own part. A Manager may suggest a Floor, but not add one.
  - **Approval:** its Plan always waits for the Owner.
  - **Order:** a dependent issue starts once the pull request it needs has merged and Merge Watch sees that default branch green. With no CI, or Merge Watch off, merged is enough. Independent issues run in parallel.
  - **Context:** a dependent issue's Agents get the merged pull request's summary and diff, read-only, untrusted and within the prompt budget.
  - **Failure:** only issues that depend on a failed one wait. Nothing merged is reverted automatically. One action Notice shows what merged and what waits, with **Replan the rest** and **Stop the Joint Batch**.
  - **First release:** at most three Floors, and not for Recurring Goals or "in one PR".
- **Open:** how the Office shows it; how Work Hours that differ between its Floors affect its Forecast. It needs an ADR, and comes last because it is the largest and relies on Merge Watch.
