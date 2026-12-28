# PRD: Decisions on the phone

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #241 (2026-12-27) |
| **Label** | `prd:phone-decisions` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Issue** | [#241](https://github.com/adrianeyre/ai-office/issues/241) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Open Decision, Manager Screen |

## 1. Summary

A Notice on the Owner's phone opens the one thing to decide, with its buttons. One page lists what is waiting on every Floor.

## 2. Problem

- **A Notice opens a list.** The Owner has to find the Notice again, then follow it to the whiteboard or to GitHub.
- **Each Floor is separate.** Nothing on the phone says what is waiting across them all.

## 3. Settled with the Owner

| Question | Answer |
|---|---|
| Which decisions need the whole diff, and so a larger screen? | **Only risky merges:** a pull request over the Floor's changed-lines limit, or one that changes an Owner-only Path. Plans, answers, sending back and every other merge can be decided on the phone |

From the [outline](./later-features-waves-2-to-4.md): it covers decisions, the Manager Screen and progress, not settings. Notices link straight to the decision. The Owner signs in as usual, and Connections stay outbound only.

## 4. Non-goals

- **Settings on the phone.**
- **Deciding from an email, a chat message or a notification.** Each only links here. Since then, [ADR 0042](../architectural-decision-record/0042-the-owner-may-answer-from-outside-and-approve-only-signed-in.md) lets the Owner answer questions, but not approve, from Telegram and on calls AI Office places.
- **An app to install, or push notifications of its own.**
- **Reading a whole diff on the phone.**

## 5. Key scenarios

1. **From a Notice.** A message says that a Plan awaits approval. The Owner taps its link, signs in, and sees that Plan with **Approve**. They approve it.
2. **A small merge.** A pull request changes 40 lines. The Owner reads what it does and merges it from the phone.
3. **A risky merge.** One changes `src/auth/`, an Owner-only Path. The page says that it needs a larger screen and why. **Send back to the coder** still works.
4. **Already decided.** The Owner opens yesterday's link. The page says that nothing is waiting there now, and shows what is.
5. **Several Floors.** **Decisions** lists three things on two Floors, those that stop other work first.

## 6. Functional requirements

- **FR-525 (its own address):** every Open Decision has an address, `/floors/<floor>/manager?decision=<id>`, that opens it alone on the Manager Screen, with its line, what it is about and its buttons.
- **FR-526 (Notices link to it):** the browser notification of an action Notice about a Floor, and its link in what Connections send, open that address. A Notice about the whole Office opens on the Notice Board, as today.
- **FR-527 (signing in):** an Owner who is signed out signs in first, then lands on the Open Decision and not on a home page. Only a path within AI Office is ever followed.
- **FR-528 (gone):** an address whose Open Decision is no longer waiting says so, and shows what is waiting on that Floor.
- **FR-529 (every Floor):** **Decisions**, at `/decisions`, lists what is waiting on every Floor in use, by the same rules as the Manager Screen (FR-481), each with its Floor's name and a link to it. The phone's view of the Office links to it with a count.
- **FR-530 (a larger screen):** on a phone, merging a pull request that is over the Floor's changed-lines limit or changes an Owner-only Path is not offered. The page says that it needs a larger screen, and which rule says so. When the pull request's files cannot be read, it says that too, and merging is not offered.
- **FR-531 (everything else):** approving a Plan, answering, sending back and every other merge work at 360 px wide without sideways scrolling, with targets of at least 44 px.
- **FR-532 (progress):** the Manager Screen's **Check on progress** and what is under way work on the phone as they do elsewhere.
- **FR-533 (only here):** deciding is done only by a signed-in Owner in AI Office. No link decides anything by being opened, and Connections take nothing in, but for the answers ADR 0042 allows.

FR-530 is about what fits on a screen, not about who may merge. The merge itself is held by the same rules on every screen.

## 7. Verification

- **Unit tests:** which merges need a larger screen, and why; where a Notice links.
- **Pen-test cases:** a sign-in that would lead outside AI Office; opening an address decides nothing; the addresses need a session.
- **Browser tests:** scenarios 1 to 5 at 360 px, with axe, in light and dark.

## 8. Split into issues

1. An address for each Open Decision, and Notices that link to it, signing in first when needed (FR-525 to FR-528, FR-533).
2. **Decisions**, across every Floor (FR-529).
3. Merges that need a larger screen (FR-530).
4. The phone layout of all of it (FR-531, FR-532).

All four are built together, in the pull request for #241.
