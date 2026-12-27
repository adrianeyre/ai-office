# PRD: The Manager Screen

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #202 to #212 (2026-12-27). The Owner tries scenarios 1 to 4 on the pull request before it is merged |
| **Label** | `prd:manager-screen` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0034](../architectural-decision-record/0034-starting-ticked-issues-approves-their-plan.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Manager Screen, Starting Choice, Next Step |

## 1. Summary

One screen for working with a Floor's Manager. It says what needs the Owner, offers six things to do in plain words, and guides each one with a few questions. Typing still works, and is never needed.

## 2. Problem

- **The Owner has to know what to type.** Work starts with "complete issues 1 to 5", `/goal` or one of seven Skills that start a Grilling Session. Nothing on the page says which to use.
- **There are two places.** The Meeting Room has buttons for some of the same jobs, apart from the chat.
- **What is waiting is spread out**, over Notices, the whiteboard, GitHub and the conversation.

## 3. Settled with the Owner

- **One screen** replaces the chat page and the Meeting Room's panel. In 3D the Agents still gather at the table.
- **Three layouts, one screen.** **Step by step** is the default: a home page, then each job takes over the screen, one question at a time, or a short form all at once on a wide screen. Of the three prototypes it was the easiest to understand, and the best on a phone. **Chat** and **Side by side** can be chosen instead. All three do the same things, and Step by step is built and tried first.
- **Six Starting Choices**, with no Skill names.
- **At most three questions**, then a summary with **Start** and **Change**. **Start** approves the work described.
- **At most three Next Steps** on a message, chosen from the state of the work and never by a Model.
- **"What needs me?" is at the top**, and gone when nothing waits. During a job it shrinks to a count.
- **Typing works as it does today.** An equivalent command is shown only when one really exists.
- **Ticked issues follow the Floor's Merge Policy.** What the Manager writes from a description still waits for the Owner to merge.

## 4. Non-goals

- **Removing commands or Skills.**
- **A different Manager.** What it can do and is trusted with stays the same, but for ADR 0034.
- **Floor settings on this screen**, and changes to the direct chats or the Terminal.
- **Answering from outside AI Office.**
- **Layouts of the Owner's own**, or a feature that only one layout has.

## 5. Key scenarios

1. **The first visit.** The Owner opens a new Floor's Manager and sees "What would you like to do?" and six choices. They choose **Build something new**, type one sentence, keep the defaults and press **Start**, having read no guide.
2. **Existing issues.** They tick #3, #4 and #7 and keep "in one pull request". The summary says "Work on #3, #4 and #7, in one pull request. About 2 to 4 hours." They press **Start**, and no Plan waits on the whiteboard.
3. **Something is waiting.** "2 things need you" shows a pull request to merge and a blocked issue. They choose **Answer**, reply, and one is left.
4. **An idea.** They choose **Think an idea through** and say that they want a PRD and issues at the end. A Grilling Session starts, one question at a time, each with a recommended answer to accept.
5. **Out of date.** The Plan was approved in another tab. **Approve** says so and changes nothing.
6. **By typing.** They type "complete issues 1 to 5", and it does just what it did before.
7. **On a phone.** A Notice's link opens the decision itself.
8. **Another layout.** Halfway through a form on their desktop, the Owner switches to Side by side. Their answers are still there. Their phone stays on Step by step.

## 6. Functional requirements

### 6.1 One screen

- **FR-477 (where):** the screen is at `/floors/<floor>/manager`. The Manager, the meeting room's table, the **Meeting Room** button and the phone view all open it. Old links, `?skill=` included, keep working.
- **FR-478 (home):** in Step by step, in order: what needs the Owner, the Manager's latest message with its Next Steps, the Starting Choices, and what is under way. The whole conversation is one click away.
- **FR-479 (nothing lost):** everything the Meeting Room's panel and the chat page offer today can still be reached, **Stop everything**, attachments, the task list, the Model picker and past Grilling Sessions included. The panel is removed only once that is so.
- **FR-480 (a job):** in Step by step, a job takes over the screen with its name, its place ("question 1 of 2"), **Back** and **Cancel**. Leaving keeps what was entered until the page is closed. On a wide screen, a form of three questions or fewer is shown whole.

### 6.2 What needs the Owner

- **FR-481 (what counts):** this Floor's open action Notices, Plans awaiting approval, a Grilling round awaiting answers and issues waiting for a reply. Each appears once, the oldest first, after anything that stops other work.
- **FR-482 (acting):** each has a line saying what is wanted and its buttons. The first three are shown, with **Show all** for the rest. With none, the strip is gone.
- **FR-483 (during a job):** it becomes a count, such as "2 need you", that opens the list without losing the job.

### 6.3 Starting

- **FR-484 (the choices):**

  | Starting Choice | Asks | Starts |
  |---|---|---|
  | **Build something new** | what; one pull request or several | a request, as `/goal` does |
  | **Work on existing issues** | which, ticked from a list that can be searched; one pull request or several | a Batch of exactly those issues |
  | **Think an idea through** | the idea; what to have at the end (a PRD, a Spec, issues from documents already written, or only a clearer idea) | the Grilling Session that gives it |
  | **Fix a bug** | what happens, or the error; what should happen, if known | a request, as `/goal` does |
  | **Check on progress** | nothing | the status report, with what is running, blocked and finished |
  | **Look after the code** | which Sweep, or a Release | that Sweep, or a Release to approve |

  [New product from an idea](./new-product.md) adds a seventh, **Start a new product**.

- **FR-485 (questions):** at most three each, with a default wherever one is sensible. Only what cannot be guessed is required.
- **FR-486 (the summary):** it says in plain words what will happen, the Forecast when there is one, whether the pull requests will wait for the Owner, and anything left out with the reason. **Start** does exactly what it says.
- **FR-487 (Start approves):** **Start** stands as the Plan's approval, whatever the Floor's plan approval setting. A Joint Batch's Plan and a Recurring Goal's still wait on the whiteboard. A Plan that would leave the summary (an issue added, or more pull requests) waits too.
- **FR-488 (merging):** a Batch of ticked issues follows the Floor's Merge Policy, with every hold it has. One that holds any issue the Manager wrote goes to the Owner to merge, as today ([ADR 0034](../architectural-decision-record/0034-starting-ticked-issues-approves-their-plan.md)).
- **FR-489 (the same checks):** ticked issues pass the checks a typed command's do. One somebody else opened, without the Owner's `ai-office` label, is listed but cannot be ticked, with the reason.
- **FR-490 (once):** pressing **Start** twice, or again after a lost connection, starts one piece of work.
- **FR-491 (cannot start):** a choice that cannot work now says why and links to what fixes it, such as no sandbox runner, a paused Manager or "Manager spins off work from chat" turned off.

### 6.4 Next Steps

- **FR-492 (from the state):** plain code chooses them from what the message is about: a Plan awaiting approval, a blocked issue, a pull request to merge, a finished Batch, an ended Grilling Session or a failure. A Model's text can never add, name or choose one.
- **FR-493 (at most three):** the recommended one comes first and is highlighted. One that cannot be undone asks first.
- **FR-494 (still true):** the state is checked again when a Next Step is chosen. When it has changed, nothing is done and the message says what is true now. Older messages show what was chosen, not live buttons.

### 6.5 Typing

- **FR-495 (the box):** always on the home page and in the conversation. Free text, commands, `/skills`, `@` files and attachments work as they do today.
- **FR-496 (More):** opens the commands and the Floor's Skills, each with a line saying what it does.
- **FR-497 (the equivalent):** after a choice, the conversation shows the command that does the same, only when one exists and does exactly that. Otherwise nothing is shown.

### 6.6 Grilling Sessions

- **FR-498 (one at a time):** in Step by step, a round's questions are shown one by one; the other layouts show the whole round. Each comes with the recommended answer and **Use this answer**, or a box for the Owner's own. **Accept the rest** takes the remaining recommendations. The Owner reviews the answers before they are sent.

### 6.7 For everyone

- **FR-499 (accessible):** everything works by keyboard and with a screen reader. Focus moves to each new question, and changes are announced. There are no serious or critical axe violations, in light and dark.
- **FR-500 (phones):** it works at 360 px wide without sideways scrolling, with targets of at least 44 px. The strip takes at most a third of the screen before **Show all**.
- **FR-501 (plain words):** the labels need no knowledge of AI Office. The glossary's terms are used where the Owner will meet them again.
- **FR-502 (recorded):** what is started and approved here is in the Activity Feed as it is when typed, naming the choice that stands as approval.

### 6.8 Layouts

- **FR-503 (three):** the screen has three layouts, sharing the same choices, forms, Next Steps, rules and wording. Only the arrangement differs:
  - **Step by step**, the default, as FR-478 and FR-480 describe;
  - **Chat:** one column, with the choices, forms and rounds inside the conversation;
  - **Side by side:** the choices, the current job and the conversation in three columns, which become three tabs on a phone.
- **FR-504 (switching):** **View**, in the screen's menu, changes the layout at once. What was entered, the open job and the Owner's place in a Grilling Session are kept. The first visit never asks for a layout.
- **FR-505 (remembered):** the choice is remembered on each device. A device with none uses Step by step.

## 7. Verification

- **Unit tests:** each choice's summary and what it starts; Next Steps for every state; when an equivalent command exists.
- **Orchestrator scenarios:** 1 to 6 and 8 in §5; **Start** pressed twice; ticked, written and mixed Batches under each Merge Policy.
- **Pen-test cases:** issue titles and Model replies that imitate a button, a Next Step or a summary; a ticked issue edited by somebody else before **Start**.
- **Browser tests:** every scenario in each layout, at phone and desktop widths, by keyboard, with axe, in light and dark.
- **Try it:** the Owner does scenarios 1 to 4 without the guide. Whatever makes them stop is fixed before the old panel goes.

## 8. Split into issues

1. The home page and the whole conversation, with everything that is there today (FR-477, FR-478, FR-495, FR-496).
2. What needs the Owner (FR-481 to FR-483).
3. The guided form and its summary, with **Work on existing issues** (FR-480, FR-484 to FR-491).
4. **Build something new** and **Fix a bug** (FR-484).
5. **Think an idea through**, and rounds one question at a time (FR-484, FR-498).
6. **Check on progress** and **Look after the code** (FR-484).
7. Next Steps (FR-492 to FR-494, FR-497).
8. Bring the Meeting Room into it and remove the panel (FR-477, FR-479).
9. Accessibility, phones, the guide and the Owner's trial (FR-499 to FR-502).
10. The **View** switch and the Chat layout (FR-503 to FR-505). Blocked by the Owner's trial of Step by step.
11. The Side by side layout (FR-503). Blocked by the **View** switch.
