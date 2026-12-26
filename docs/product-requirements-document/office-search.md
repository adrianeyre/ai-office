# PRD: Office search

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #146 (2026-12-26) |
| **Label** | `prd:office-search` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Office Search |

## 1. Summary

One search box, opened from any page, finds issues, chats, Plans, Notices, Guidelines and settings on every Floor.

## 2. Problem

Finding an old decision means knowing which Floor and page it is on.

## 3. Settled with the Owner

- **Ranking:** an exact issue number or title first, then the best text match, then the newest.
- **Archived Floors** are left out unless a box is ticked.
- **Shortcut:** Ctrl+K, or Cmd+K on a Mac.
- **Speed:** results within half a second with a year of data.

## 4. Non-goals

- **Searching code**, pull request diffs, Gateway requests or the Activity Feed.
- **Searching by meaning.** It matches words, and the starts of words. It asks no Model.
- **Searching for Agents.** Only the Owner has it.

## 5. Key scenarios

1. **An old decision.** The Owner presses Ctrl+K and types "rounding". A Plan from March and a Manager chat message come up. Enter opens the chat at that message.
2. **A number.** "#214" puts issue 214 first.
3. **A setting.** "round cap" offers the setting on each Floor, and opens the page at it.
4. **Gone.** A Notice deleted by retention is no longer found.

## 6. Functional requirements

- **FR-360 (what is searched):** issues on each Floor's repository (title and text); the Owner's chats with Managers, Agents and the Terminal; every Plan's latest version; Notices, open or closed; the Guidelines in force; and settings, by name and description, never by value.
- **FR-361 (matching):** every word must be in the result, as a word or the start of one, in any order and any case.
- **FR-362 (ranking):** as §3. At most 50 results are shown, with a line saying when there are more.
- **FR-363 (a result):** its kind, Floor, title, date and a short extract. It can be narrowed by kind and by Floor. Archived Floors are left out unless **Include archived Floors** is ticked.
- **FR-364 (opening):** an issue opens on GitHub. A chat opens at its message, a Plan on its whiteboard, a Notice on the Notice Board, open or closed, a Guideline at its card and a setting at its place on its page.
- **FR-365 (no credentials):** text is redacted before it is indexed and again before it is shown, so a credential is not in the index and cannot be found. When a new secret is registered, the index is redacted again.
- **FR-366 (retention):** an index entry goes with what it came from, in the same transaction.
- **FR-367 (fresh):** what AI Office holds is found within a minute, and a change to an issue on GitHub within ten.
- **FR-368 (speed):** results come back from the server within 500 ms with a year of data: 20 Floors, 10,000 issues, 100,000 chat messages, 2,000 Plans and 10,000 Notices. When a word is so common that many of the newest entries have it, only the newest are ranked. An issue number or an exact title is always found.
- **FR-369 (for everyone):** it works by keyboard alone, tells a screen reader how many results there are and which is chosen, and fills the screen on a phone, where a button opens it.

## 7. Verification

- **Tests with real Postgres:** each kind found and opened; ranking; filters; archived Floors; redaction; retention; and the time taken at the size in FR-368.
- **Pen-test case:** credentials in each kind, searched for in the index and in results.
- **Component and accessibility tests:** the shortcut, arrow keys, Escape, announcements and phone width.

## 8. Split into issues

1. The index, kept up to date, redacted and in step with retention (FR-360, FR-365 to FR-368).
2. Searching and ranking (FR-361 to FR-364).
3. The search box (FR-363, FR-364, FR-369).
