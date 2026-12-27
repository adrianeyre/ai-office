# PRD: Undo a settings change

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #115 and #116 (2026-12-26) |
| **Label** | `prd:undo-settings` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Put back |

## 1. Summary

The Activity Feed records what each setting was before and after a change ([Steering work in flight](./steering-work-in-flight.md), FR-178). This adds **Put back**, which returns a setting to its earlier value.

## 2. Problem

The Owner can see that a Token Cap went from 2,000,000 to 5,000,000, but must find the setting's page and type the old value again. With several settings changed at once, it is easy to miss one.

## 3. Goals

1. One action returns a setting to a value the Activity Feed shows.
2. Putting back is as safe as editing: the same checks, the same record.

## 4. Non-goals

- **Credentials.** Their values are never recorded.
- **Deleted things.** A deleted Agent, Hook or Connection is not brought back.
- **Long text**, such as Role instructions or a Skill's body, which is recorded only as a character count.
- **Returning the whole Office to a point in time.** That is a backup's job ([Backups](./backups.md)).

## 5. Key scenarios

1. **A cap raised overnight.** The Owner opens the change, chooses **Put back**, and the Floor's daily Token Cap is 2,000,000 again. The Activity Feed gains "5,000,000 → 2,000,000, put back by Laptop password".
2. **Changed since.** The Round Cap went 10 → 5, then 5 → 20. Putting back the first change shows "It is 20 now. Put back to 10?" and waits for a yes.
3. **No longer valid.** A required reviewer has been removed since. **Put back** is refused, with the reason the settings page would give.

## 6. Functional requirements

- **FR-215 (where):** each setting in a `config.changed` event whose earlier value was recorded in full has **Put back** in the Activity Feed. One that cannot be put back says why: "value hidden", "text not kept" or "no longer exists".
- **FR-216 (same path):** putting back goes through the same validation and side effects as editing that setting on its own page. A value that is no longer allowed is refused with that page's message.
- **FR-217 (changed since):** when the setting's current value is not the one the event left it at, the Owner is shown the current value and must confirm.
- **FR-218 (several at once):** an event that changed several settings offers **Put back** for each and for all that can be. Putting all back applies every one or none.
- **FR-219 (Owner only):** only the Owner may, in the web app or its API. Managers and Agents cannot.
- **FR-220 (recorded):** putting back is a new `config.changed` event, with its before and after values, who did it, and the event it put back. It can itself be put back.

## 7. Verification

- **Unit tests:** which recorded changes can be put back, and the reason for each that cannot; the changed-since check; all or none.
- **Route tests:** every setting that records its value either round-trips through **Put back** or is listed as unsupported, so a new setting cannot be missed silently; a Gateway Key is refused.
- **Component tests:** the button, the confirmation and the reasons.

## 8. Rollout

One release, described in the guide's [Events and chat](../guide/events-and-chat.md). Events recorded before this ships can be put back when they hold their values.
