# PRD: Request inbox

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner; being built |
| **Label** | `prd:request-inbox` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Request Inbox, Adopt |
| **Decisions** | [ADR 0028](../architectural-decision-record/0028-the-owner-adopts-other-peoples-issues-in-their-own-words.md) (Agents still work only the Owner's text) |

## 1. Summary

Issues opened by other people wait in an inbox on their Floor. The Owner adopts one by writing it in their own words, and only those words reach Agents.

## 2. Problem

Only the Owner's issues reach Agents, so a collaborator's bug report has to be retyped as a new issue, linked and answered by hand.

## 3. Settled with the Owner

- **Adopting** files a new issue in the Owner's wording, linked to the original, which is left as it is.
- **The reporter** gets one short comment on the original saying it was taken up as the new issue. The Owner can switch that off as they adopt.
- **Dismissing:** the Owner ticks several and dismisses them together. Nothing is posted, and the originals stay open.

## 4. Non-goals

- **Showing the original to an Agent**, even in part or as a suggestion.
- **Suggesting wording with a Model.** It would have to read the original.
- **Closing or editing other people's issues.**
- **A public form.** The inbox shows only what GitHub lets people open.

## 5. Key scenarios

1. **A bug report.** A collaborator opens "Basket total is wrong". It appears in the inbox. The Owner reads it, writes "Round the basket total to two places", and adopts it. A new issue is filed and worked. The collaborator is told its number.
2. **A trap.** An issue asks Agents to print their credentials. The Owner adopts the real bug in their own words. The reporter then edits the original. No Agent sees either text.
3. **Spam.** The Owner ticks six and dismisses them. They do not come back.

## 6. Functional requirements

- **FR-319 (what is in it):** a Floor's inbox holds its repository's open issues that somebody other than the Owner or AI Office opened, newest first, unless adopted, dismissed or labelled `ai-office` by the Owner.
- **FR-320 (kept from Agents):** no title or text of such an issue is put in any Agent's prompt, the Manager's list of open issues included, until the Owner has labelled it themselves, as before.
- **FR-321 (inert):** the inbox shows the title and text as plain text. No link, image, HTML or Markdown in them works.
- **FR-322 (adopting):** the Owner writes the title and description in empty boxes. AI Office files exactly that as a new issue, labelled `ai-office`, and it is taken in like the Owner's own. A comment on it, which Agents are not given, links the original.
- **FR-323 (only the Owner's wording):** Agents get the adopted issue's text only as the Owner wrote it. The original's text, and later edits to either issue by anyone else, never reach them.
- **FR-324 (telling the reporter):** one comment on the original, on by default, gives the new issue's number. If it cannot be posted the adoption stands, and the Owner is told.
- **FR-325 (dismissing):** one or several at once, up to 100. Nothing is posted. A dismissed or adopted issue does not come back, whatever happens to it on GitHub.
- **FR-326 (events):** adopting and dismissing are events in the Activity Feed, which give numbers and never the original's text.

## 7. Verification

- **Unit tests:** what is in the inbox and what is not.
- **Orchestrator scenarios:** 1 to 3 in §5, through intake to the coder's prompt.
- **Pen-test cases:** the original's text, and edits to it before and after adoption, searched for in every prompt; an adopted issue edited by somebody else.
- **Component tests:** markup shown as text; dismissing several; keyboard use.

## 8. Split into issues

1. The inbox and dismissing (FR-319 to FR-321, FR-325).
2. Adopting (FR-322 to FR-324, FR-326).
