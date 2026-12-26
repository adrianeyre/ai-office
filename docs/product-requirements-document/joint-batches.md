# PRD: Joint Batches

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner (2026-12-26) |
| **Label** | `prd:joint-batches` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Joint Batch, Merge Watch |
| **Decisions** | [ADR 0027](../architectural-decision-record/0027-a-joint-batch-links-one-batch-per-floor.md) |
| **Issue** | [#153](https://github.com/adrianeyre/ai-office/issues/153) |

## 1. Summary

The Owner gives one Goal to several Floors, such as an API and the web app that uses it. The Manager of the Floor where it is typed plans it across those Floors. Each Floor works its own part as an ordinary Batch, and an issue that needs another Floor's change waits until that change has merged and its branch is green.

## 2. Problem

A change that spans two repositories is two unrelated pieces of work today. The Owner writes both, works out the order, and starts the second by hand. The second Floor's Agents never see what the first one changed.

## 3. Goals

1. One Goal, one Plan and one approval for work across up to three Floors.
2. Dependent work starts by itself, on something that works.
3. A failure on one Floor holds back only what needs it.

## 4. Non-goals

- **An issue or a pull request that spans repositories.** Each belongs to one Floor.
- **Merging Floors' pull requests at the same moment.**
- **More than three Floors, Recurring Goals, or "in one PR"**, in the first release.
- **Reverting merged work when something later fails.**

## 5. What the Owner settled

| Question | Answer |
|---|---|
| How does the Office show a Joint Batch? | On **each Floor's whiteboard**: its own part, labelled as a Joint Batch, with the issues it waits for on other Floors as links. The leading Floor's whiteboard shows the whole combined Plan |
| How do Work Hours that differ affect its Forecast? | Each issue is forecast in **its own Floor's Work Hours**, following the dependencies, so the total is the longest chain. Work Hours and Forecasts are [planned](./capacity-and-forecasts.md) and not built. This is built with them |

## 6. Key scenarios

1. **API, then web.** On `api`, the Owner types `/goal across web-shop: add gift cards to checkout`. Ada reads both repositories and plans #A on `api`, then #B on `web-shop`. `web-shop`'s Manager checks its part. The Owner approves. #B starts once #A's pull request has merged and `api`'s default branch is green, and its coder is shown what #A changed.
2. **In parallel.** A third issue, on `web-shop` alone, depends on nothing and starts at once.
3. **A failure.** #A goes to `needs-human`. #B waits, and the independent issue carries on. One Notice says what merged and what waits, and offers **Replan the rest** and **Stop the Joint Batch**.
4. **A suggestion.** The Goal also needs `mobile`, which it does not name. The Plan says so. The Owner sends the Goal again with `mobile` in it.
5. **Refused.** A Goal across four Floors, one ending "in one PR", or a Recurring Goal across Floors is refused, saying why. Nothing is filed.

## 7. Functional requirements

- **FR-291 (asking):** `/goal across <Floor>, <Floor>: <Goal>` in a Manager chat asks for a Joint Batch. Floors are named by name or id, and matched by plain code. The Floor it is typed on leads and is always included. A name that matches no Floor in use is refused.
- **FR-292 (refused):** more than three Floors, a Recurring Goal, and "in one PR" are refused with the reason, before a model is asked.
- **FR-293 (read-only, named Floors only):** while planning, the leading Manager reads the named Floors' repositories through tools that take a Floor's name and refuse any the Owner did not name. The set is fixed when the Goal is typed. Nothing a model or a repository says can add to it. The Manager may suggest a Floor in words.
- **FR-294 (the combined Plan):** the Plan lists each issue with its Floor, what it asks for, its Acceptance Criteria and the issues it depends on, on any of the Floors. Plain code refuses a Plan with an unnamed Floor, an unknown dependency or a circle.
- **FR-295 (each Manager checks):** each other Floor's Manager checks its own part, by its own Model with its own Gateway Key, and the leading Manager revises the Plan once for any concerns. A Plan is shown to the Owner only once every Manager has checked it. When one cannot, the Owner is told which and why, and nothing is filed.
- **FR-296 (approval):** the Plan always waits for the Owner, whatever any Floor's plan approval says. The Owner approves it, sends it back with a note, or discards it. Issues are filed only once it is approved.
- **FR-297 (one Batch per Floor):** on approval, each Floor's issues are filed on its repository and become an ordinary Batch there. Each keeps that Floor's Agents, Token Caps, Guidelines and Merge Policy.
- **FR-298 (order):** an issue starts once every issue it depends on is closed by a merged pull request, and the default branch it merged into is green as Merge Watch sees it. Where that branch has no CI, or Merge Watch is off, merged is enough. Independent issues run in parallel.
- **FR-299 (what a dependent issue is told):** at every Stage, its Agents are given each merged pull request it depends on: its title, description and diff, redacted, quoted as untrusted data, and cut to a share of the prompt budget. They get no access to the other repository.
- **FR-300 (failure):** an issue has failed when it reaches `needs-human` or is closed without a merged pull request. Only the issues that depend on it, directly or not, wait. Nothing merged is reverted. One action Notice on the leading Floor lists what merged and what waits, with **Replan the rest** and **Stop the Joint Batch**. It closes itself if the issue recovers.
- **FR-301 (replan the rest):** the leading Manager plans again what has not started, told what merged and what failed. The new version is checked and approved as the first was. Work under way carries on.
- **FR-302 (stop):** issues not started leave their Batches, work under way stops and goes to the Owner, and what merged stays.
- **FR-303 (shown):** each Floor's whiteboard shows its part, labelled as a Joint Batch, with links to the issues it waits for. The leading Floor's shows the whole Plan with each issue's Floor and state, each Manager's check, and the Owner's choices.
- **FR-304 (Forecast):** when Forecasts are built, each issue's is worked out in its own Floor's Work Hours, along the dependencies. The Joint Batch's is the longest chain.

## 8. Verification

- **Unit tests:** reading the Goal and each refusal; checking a combined Plan; when a dependent issue may start, for a green, broken, unfinished, unwatched and CI-free branch; what waits on a failure.
- **Orchestrator scenarios with fake GitHub:** scenarios 1 to 5 in §6.
- **Pen-test cases:** a planted instruction to read or add another Floor is refused by plain code; a merged pull request's text reaches Agents only as quoted data.
- **Component tests:** the whiteboard on the leading Floor and on another.

## 9. Rollout

One release, after Merge Watch, with a migration. The guide's [Batches and memory](../guide/batches-and-memory.md) describes it.
