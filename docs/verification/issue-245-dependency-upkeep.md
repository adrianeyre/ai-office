# Issue #245: Dependency Upkeep — verification

Built to its [PRD](../product-requirements-document/dependency-upkeep.md), FR-649 to FR-660.

## What was built

- **The service:** `packages/orchestrator/src/dependency-upkeep/`: choosing versions (`versions.ts`), reading `package.json` files (`manifests.ts`), npm's registry and release notes (`registry.ts`), what it writes (`words.ts`), its records (`store.ts`) and the week itself (`dependency-upkeep.ts`).
- **The hold:** `MergeFlowOptions.ownerOnly` in `packages/orchestrator/src/merge/merge.ts`, asked beside Merge Watch's, before any Merge Policy or label.
- **The report:** the coder flow tells `delivered` of each push, and the pull request's text is written from the branch's own `package.json` files and the coder's words.
- **Around it:** migration `dependency_upkeep`, routes in `apps/server/src/dependency-upkeep/`, the Floor Settings card, events, Put back, and configuration export and import.

## Acceptance criteria

"Scenarios" is `packages/orchestrator/src/dependency-upkeep/dependency-upkeep.test.ts`.

- [x] **AC1 (settled PRD first):** committed as `08bda4f`, before the code.
- [x] **AC2 (one a week for each Floor that turns it on):** a run is kept before anything is filed, and two unique indexes allow one a week and one open. Scenarios: "makes no second in a week, even once the first has gone, run by hand or not", "makes no other while the last is open, and says so", "does nothing while it is off, or its Floor archived", and both under "a restart". Scenario 1 also runs on Postgres 18.
- [x] **AC3 (what changed and had to be fixed):** Scenarios: "files one issue, and its pull request says what was made, left out and major".
- [x] **AC4 (never merged automatically):** `packages/orchestrator/src/merge/merge.test.ts`: "sends the upkeep's pull request to the Owner on …, whatever its labels", on each Merge Policy, with and without `ai-office:auto-merge`, reviewers' approvals and CI both in. Its issue there has no `dependency-upkeep` label, so taking the label off changes nothing.
- [x] **AC5 (changelogs are untrusted):** `dependency-upkeep.pen-test.test.ts`: "reaches the coder as one closed quote of untrusted text", with a changelog that closes its quote, and "repeated by the coder, stays code on the pull request, and makes nothing true". `choosing.test.ts`: "asks only the three addresses, whatever a package says of itself".
- [x] **AC6 (one that cannot pass is left out with why):** Scenarios: "files one issue…", where one of nine is undone and the other eight are made; and "says the coder gave no reason when it gave none".

## Scenarios of the PRD

| §5 | Test |
|---|---|
| 1. A normal week | "files one issue, and its pull request says what was made, left out and major" |
| 2. Too new | "does not use yesterday's version, but the newest 7 days old" |
| 3. A Security Alert | "puts a Security Alert's fix first, linked, and leaves out one being worked" |
| 4. Last week's is still open | "makes no other while the last is open, and says so" |
| 5. A hostile changelog | `dependency-upkeep.pen-test.test.ts` |
| A restart after filing | "files nothing twice when it stopped after filing, before keeping the issue" |

## Also checked

- npm's registry and GitHub's releases, for real, once: `lodash`, `@tanstack/react-query` and `zod` each gave a version and its notes.

## Not checked

- A whole week with a real coder on a real repository. That a coder makes the upgrades one by one rests on the issue's words; what it made is read from its branch.
