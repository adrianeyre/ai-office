# PRD: Remote sandbox runners

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner: issue #250 (2026-12-27) |
| **Label** | `prd:remote-runners` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0037](../architectural-decision-record/0037-remote-runners-connect-outwards-and-hold-work-on-a-lease.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Runner |

## 1. Summary

Sandboxes run on more machines that the Owner has. Each connects outwards to AI Office, and holds its work on a lease.

## 2. Problem

One machine limits how many Agents work at once, and iOS work needs a Mac.

## 3. Settled with the Owner

- **Enrolling:** the Owner makes a code that works once, for 15 minutes. The machine swaps it for a key of its own.
- **Removing:** revokes the key and cuts the connection at once.
- **A lost machine:** after 2 minutes of silence its lease ends, its keys are revoked, and its work starts again elsewhere from the last pushed commit. Late results are refused.
- **Macs:** each sandbox gets a macOS virtual machine that is thrown away afterwards. This is decided here and built later: until then, enrolling a Mac is refused.
- **Linux first**, on machines the Owner has.

## 4. Non-goals

- **Macs, in this release.**
- **Renting machines**, or starting and stopping them.
- **Previews, model calls and Manager chats on a Runner.** They stay on AI Office's own machine.

## 5. Key scenarios

1. **A second machine.** The Owner makes a code, runs one command on the machine, and it appears as ready. The next two issues run on both machines at once.
2. **It loses its network.** After 2 minutes its work goes back to the queue. When it returns with a result, the result is refused and its sandbox removed.
3. **Removed while working.** Its connection closes, its key and its sandbox's keys stop working, and its work goes back to the queue.
4. **None enrolled.** Everything runs as it does today.
5. **A Mac.** Enrolling it is refused, with the reason.

## 6. Functional requirements

- **FR-574 (enrolling):** the Owner names a machine and gets a code that works once within 15 minutes. The Runner sends it to AI Office and gets a key, kept only on that machine, of which AI Office keeps a hash. Guesses are limited.
- **FR-575 (outwards only):** a Runner opens one connection to AI Office's address, over TLS unless it is on the same machine. It listens on no port that another machine can reach.
- **FR-576 (which work):** sandboxes of the work, QA and docs Stages. Each Runner has a number of sandboxes it may run at once. AI Office gives work to its own machine first, then to the Runner with the most room.
- **FR-577 (what it is given):** the clone, the mounts and the environment a sandbox gets on AI Office's own machine, for that sandbox only. A sandbox's Git token is read-only, and is revoked when it ends.
- **FR-578 (the same limits):** each sandbox has a network of its own, reaches only the AI Gateway and the allowed hosts, and is hardened as ADR 0006 and ADR 0008 say. The same tests run against a Runner. A Runner that cannot hold these limits is not given work.
- **FR-579 (the Gateway):** a sandbox on a Runner reaches the AI Gateway through the Runner's own connection.
- **FR-580 (a lease):** a Runner says every 15 seconds that it is alive. After 2 minutes of silence its leases end, its sandboxes' Gateway and Git keys are revoked and its work goes back to the queue.
- **FR-581 (never twice):** each piece of work has a lease with a number that only goes up. A result, or a message, with an older number is refused, so no work is pushed twice.
- **FR-582 (its own side):** a Runner that cannot reach AI Office for 2 minutes removes its sandboxes and their files.
- **FR-583 (removing):** removing a Runner revokes its key, closes its connection and ends its leases, all before the Owner is told it is done.
- **FR-584 (nothing else changes):** with no Runner enrolled, nothing is different.
- **FR-585 (the Owner's view):** a page lists each machine, with whether it is connected, what it is running and when it was last seen. Only the Owner can see or change it.
- **FR-586 (events and Notices):** enrolling, removing, connecting and losing a machine are events in the Activity Feed. Losing one raises an action Notice.
- **FR-587 (Macs):** a machine that says it is not Linux is refused, with the reason.

## 7. Verification

- **Unit tests:** codes, leases, late results and choosing a machine.
- **Integration tests:** a Runner and AI Office over a real connection, with fake sandboxes: scenarios 1 to 5 in §5.
- **Pen-test cases:** the sandbox network tests of ADR 0006 and ADR 0008 against a Runner; a used, old or guessed code; a removed Runner's key; a Runner asking about another's work.

## 8. Split into issues

1. Enrol, list and remove (FR-574, FR-575, FR-583, FR-585 to FR-587).
2. Run a sandbox there, with the same limits (FR-576 to FR-579, FR-584).
3. Leases and lost machines (FR-580 to FR-582).
