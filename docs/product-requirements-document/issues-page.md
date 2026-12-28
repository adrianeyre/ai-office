# PRD: The Issues page

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Agreed with the Owner; not built |
| **Label** | `prd:issues-page` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Work State, Assigned Agent |

## 1. Summary

**Issues**, in the menu, lists every issue on a Floor's repository, with those being worked on at the top, who is on each, and links to everything about it. **All Floors** shows the same across the Office. From there the Owner can start an issue, and choose the Agent for it.

## 2. Problem

- No page lists every issue. The wall board has only those in the pipeline, the Request Inbox only other people's, and Office Search finds one at a time.
- Finding out who has an issue, and where its pull request and Preview are, takes several pages.
- The Owner can choose an Agent only on a Plan. Elsewhere the Manager chooses, and moves waiting work to whoever is free.

## 3. Settled with the Owner

- **A menu entry**, with buttons for **All Floors** and each Floor. All Floors opens on what is being worked on.
- **Five groups**, in this order: Working now, Needs you, Waiting, Not started, Closed. Closed issues are hidden until asked for.
- **In two groups at once:** an issue being worked on stays at the top, with a **Needs you** badge.
- **Search and filters** are kept in the page's address.
- **Actions** are those AI Office has already, and choosing an Agent. Issues are edited on GitHub.
- **The Owner's choice of Agent sticks**, even when another is free. For an issue not started, choosing starts it.
- **Other people's issues** are listed, and adopted in the Request Inbox before they can be started.
- **The Overview page stays**, by Agent. The two link to each other.

## 4. Non-goals

- **A board to drag issues across**, saved views and exporting.
- **Editing an issue:** its title, text, labels, assignee on GitHub, or closing it.
- **Choosing a reviewer.** Review stays with the Floor's required reviewers.
- **Tokens and cost.** They stay on Analytics.
- **Pull requests that belong to no issue.**

## 5. Key scenarios

1. **Who is on what?** The Owner opens **Issues** and presses **All Floors**. Three issues are being worked on, on two Floors. The longest running is first, with its Agent and pull request.
2. **Finding one.** On web-shop they type "basket" and choose **Not started**. Two are left. The address, opened tomorrow, shows the same view.
3. **Given to Ada.** They choose Ada for #41, read the summary, which names her, and press **Start**. Ada is busy and Ben is free. The row says **Waiting for Ada (your choice)**, and Ben does not take it.
4. **Handed over.** Ada is working on #41. They choose Ben and confirm. Ada's work is saved to the branch, and Ben carries on from it.
5. **Ada is paused.** A Notice says that #41 waits for her, with **Give to someone else** and **Let the Manager choose**.
6. **What happened to #12?** Its panel shows that it was picked up, coded, sent back twice, passed by QA and merged, with who and when.
7. **A stranger's issue.** It is marked **From someone else**. It cannot be ticked, and links to the Request Inbox.
8. **GitHub is down.** The list still opens, and says when it was last read.

## 6. Functional requirements

### 6.1 Finding it

- **FR-788 (where):** **Issues** is in the menu, at `/issues`. A row of buttons has **All Floors** and each Floor in use; with too many to fit, the rest are in a list. The choice is in the address, and this browser remembers the last. The wall board (**All issues**), the Notice Board when it shows one Floor, the Manager Screen, the Overview page and the phone's Office link to it.
- **FR-789 (All Floors):** has a Floor column. Working now is open, and the other groups are folded with their counts.
- **FR-790 (New):** links to the Manager Screen's **Build something new** and **Fix a bug**, for the Floor shown. All Floors asks which.

### 6.2 The list

- **FR-791 (which issues):** every issue on the repository, never a pull request. Archived Floors are left out.
- **FR-792 (Work State):** each issue has exactly one, the first that fits:
  1. **Working now:** an Agent, or a review round, is running on it.
  2. **Needs you:** an Open Decision is about it, or it is at `needs-human`.
  3. **Waiting:** it is queued, held or in an open Batch, or waits for CI or to be merged. The reason is given.
  4. **Not started:** it is open, and none of these.
  5. **Closed.**
- **FR-793 (order):** Working now, the longest running first. Needs you, what stops other work first, then the oldest. Waiting, in the order they should start. The others, the latest change first. Sorting by a column sorts within each group.
- **FR-794 (each row):** number and title, labels, Size, who opened it, when it last changed, Stage, Agent with their Avatar, how long they have been on it, and rounds of review. It links to GitHub, the Agent, the live view, the pull request and its checks, the Preview, the branch, the Plan and its open Notices. A link is shown only when there is something to open.
- **FR-795 (search and filters):** search matches number, title and description, as Office Search matches words. Filters are Work State, Stage, Agent, label, Size, Batch and who opened it. **Needs you** also finds issues with its badge. All cover every issue, not only those shown, and **Clear** removes them.
- **FR-796 (large repositories):** each group shows 50, with its count and **Show more**. Working now shows all. With 10,000 issues the page, a search and a filter each answer within 500 ms.
- **FR-797 (fresh):** what AI Office does shows live. A change on GitHub shows at once with webhooks on, and within about a minute without. **Refresh** reads again. AI Office keeps its own copy, reads only what changed, and says when it last could.
- **FR-798 (untrusted):** titles, descriptions and labels are redacted and shown as text, never as HTML, and images in them are not fetched. Another person's issue is marked. Nothing here gives its text to an Agent.

### 6.3 One issue

- **FR-799 (the panel):** choosing a row opens it beside the list, at an address of its own: the description, the links, the actions and the timeline. The number still opens GitHub.
- **FR-800 (the timeline):** from the events AI Office keeps: picked up, triaged, each Agent's work, pull request, review rounds and their results, send-backs, QA, docs, Notices, merge and closing, each with who and when, and linked. It says when older events have been deleted by Retention.

### 6.4 Acting

- **FR-801 (starting):** issues that may be started can be ticked, up to 50, of one Floor at a time. **Start** opens **Work on existing issues** with them ticked, by its rules and with its summary. One that cannot be ticked says why.
- **FR-802 (the rest):** answering a question, **Send back to the coder** and **Start anyway** are offered where they are elsewhere, and do the same. An issue that has changed since the page was read is not acted on, and the page says what is true now.

### 6.5 Choosing the Agent

- **FR-803 (where):** each row and the panel have an Agent picker. Several ticked issues can be given to one Agent, who works them one at a time.
- **FR-804 (for what):** the choice is for the Stage the issue is at: work, QA or docs. For an issue not started it is the coder. The chosen coder also gets it back when review or QA returns it. At review the picker chooses the coder for its return, and says so.
- **FR-805 (who):** the Floor's Agents in that Stage, each with whether they are free or how many issues wait for them. One who does not take its Size can be chosen, with a warning. One in another work Role can be, and the issue then goes to that Role. Agents that are paused or leaving are shown, not offered, with the reason. A Contractor in a one-off Role is not offered outside its Batch.
- **FR-806 (it sticks):** neither dispatch, the Headroom Check nor the watchdog gives the work to another Agent. Stalled or failed work is tried again with the same one, and goes to the Owner after the third time, as today.
- **FR-807 (not available):** when the Assigned Agent is paused, at a Token Cap, leaving or gone, the work waits, and one action Notice offers **Give to someone else** and **Let the Manager choose**. It closes when they are available again.
- **FR-808 (not started):** choosing opens the summary with the Agent's name in it. **Start** starts it. Leaving the summary changes nothing.
- **FR-809 (in a Plan):** for an issue in a Plan that waits for approval, the choice changes the Plan's coder, and the Plan still waits.
- **FR-810 (while it is worked on):** the Owner confirms first, and is told that the new Agent has to read itself in, which uses tokens. What was done is committed and pushed, the first Agent stops, and the second goes on from there on the same branch. If the work cannot be saved, nothing changes. It counts toward no Round Cap and is not a stall.
- **FR-811 (undoing):** **Let the Manager choose** removes the choice. Work already running goes on.
- **FR-812 (limits stay):** choosing never passes a Token Cap, Work Hours, the Headroom Check, a sandbox limit, a required review or an Owner-only Path.
- **FR-813 (records):** choosing, changing and removing are events that say it was the Owner. Only a signed-in Owner can choose. No assignee is set on GitHub.

### 6.6 For everyone

- **FR-814 (accessible):** all of it works by keyboard and with a screen reader, which is told of the number of results and of an issue that changes group. A Work State is given in words as well as colour. An update moves neither the focus nor the row being used.
- **FR-815 (on a phone):** the list is cards with the title, Agent, Stage and main link, and the rest in the panel. It works at 360 px wide without sideways scrolling, with targets of at least 44 px.

## 7. Verification

- **Unit tests:** Work State for each kind of issue, and for those that fit two; order; who may be chosen.
- **Tests with real Postgres:** search and filters, and the time taken at the size in FR-796.
- **Orchestrator scenarios:** 3 to 5 in §5; a hand-over that cannot be saved; an Assigned Agent that stalls three times; a restart while work waits for them.
- **Pen-test cases:** markup, links and images in another person's issue; starting or assigning one that was not adopted; assigning without a session, to another Floor's Agent, or to a reviewer.
- **Browser tests:** scenarios 1 to 8, by keyboard, at 360 px, with axe, in light and dark.

## 8. Split into issues

1. What the list is made of: the copy of issues, Work State, order, search and filters (FR-791 to FR-793, FR-795 to FR-798).
2. The page, in the menu, for one Floor and all (FR-788 to FR-790, FR-794).
3. The panel and its timeline (FR-799, FR-800).
4. Starting, answering and sending back (FR-801, FR-802).
5. Keep the Owner's choice of Agent (FR-804, FR-806, FR-807, FR-809 to FR-813).
6. The Agent picker (FR-803, FR-805, FR-808).
7. Phones, accessibility, the links from other pages and the guide (FR-814, FR-815).
