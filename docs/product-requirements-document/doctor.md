# PRD: Doctor

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #258 and #259 (2026-12-28) |
| **Label** | `prd:doctor` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |

## 1. Summary

`node doctor.js` checks an AI Office installation and says how to fix what is wrong. It changes nothing, and works when AI Office will not start.

## 2. Problem

A wrong `.env`, a stopped Docker or a missing sandbox image each show up as a different error, often far from the cause. When the server does not start, its own pages cannot help.

## 3. Settled with the Owner

- **Read-only:** it reports, and never repairs.
- **It works with AI Office down.** What it cannot reach is skipped, and it says so.
- **It never prints a secret.**
- **It is built first.**

## 4. Non-goals

- **Repairing anything**, even when asked.
- **A page in the web app.**
- **Sending a report anywhere.**
- **Making a Model call.** Running it costs nothing.

## 5. Key scenarios

1. **Docker is stopped.** It says so and how to start it. The checks that need Docker are skipped, naming Docker as the reason.
2. **A bad key.** `ENCRYPTION_KEY` is 16 bytes. It says that it must be 32, how to make one, and warns that replacing it needs the steps in the guide. The value is not shown.
3. **All well.** Every check passes and it exits with 0.
4. **Only a warning.** The last Backup is four days old. It warns, and still exits with 0.

## 6. Functional requirements

- **FR-688 (running it):** `node doctor.js` (or `pnpm run doctor`; `pnpm doctor` alone is pnpm's own command) runs from a clone, for both `pnpm dev` and docker compose. It needs Node and nothing AI Office installs, so it also works before `pnpm install`.
- **FR-689 (results):** each check is **OK**, **Warning**, **Problem** or **Skipped**. A Warning or Problem says what is wrong and what to do, with the command or the guide's page. A Skipped check names what it was waiting for.
- **FR-690 (the machine):** the versions of Node and pnpm, whether Docker is running, the sandbox images, free disk space, and whether AI Office's port is free or is AI Office's.
- **FR-691 (`.env`):** each required setting is there and has the right shape. A setting it does not know is a Warning.
- **FR-692 (the database):** it can be reached, and its schema is the one this version expects.
- **FR-693 (what AI Office uses):** the server's health, the GitHub App's sign-in, each AI Account's last known state, Connections that are failing, and the last Backup's age and restore test. These are read from what AI Office already keeps, except the GitHub App, which GitHub is asked about.
- **FR-694 (no secrets):** no secret's value, or part of one, is ever printed. It says only that one is missing or the wrong length. All output passes the central redactor's rules.
- **FR-695 (its answer):** it exits with 1 when there is a Problem and 0 otherwise. `--json` prints the same results for scripts.

## 7. Verification

- **Unit tests:** each check's results, with what it reads stood in for.
- **Integration tests:** scenarios 1 to 4 in §5, and a run with nothing installed.
- **Pen-test cases:** a planted credential in every setting and in a database error, searched for in both kinds of output.
- **Nothing written:** files, the database and Docker are the same after a run.

## 8. Split into issues

1. The command, and the checks of the machine and `.env` (FR-688 to FR-691, FR-694, FR-695).
2. The database and what AI Office uses (FR-692, FR-693).
