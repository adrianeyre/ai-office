# Issue #250: Remote sandbox runners: verification

[Issue #250](https://github.com/adrianeyre/ai-office/issues/250), built for
Linux from its [PRD](../product-requirements-document/remote-runners.md)
(FR-574 to FR-587) and
[ADR 0037](../architectural-decision-record/0037-remote-runners-connect-outwards-and-hold-work-on-a-lease.md).

## What was built

- **The Runner's program:** `apps/runner`, started on the other machine by
  `docker/runner/start.sh` with `docker/runner/compose.yml` and the
  `runner` target of the `Dockerfile`.
  [Adding a Runner](../processes/adding-a-runner.md) is how.
- **The connection:** `packages/orchestrator/src/runners/link.ts`, many
  streams over one WebSocket, which go on after a short break. AI Office's
  end is `apps/server/src/runners/door.ts`.
- **The sandboxes:** `provider.ts` places each on AI Office's own machine or
  a Runner; `machine.ts` starts it there with the same `dockerSandbox`.
- **Codes, keys and leases:** `runners.ts` and `store.ts`, with the tables
  of the migration "runners".
- **The page:** `apps/web/src/runners-page.tsx`, at
  `/general-settings/runners`.

## Acceptance criteria

- [x] **AC1, settled before code:** the PRD's §3 and ADR 0037, committed in
      `08bda4f` before any of this.
- [x] **AC2, each machine connects outwards and opens no port:**
      `docker/runner/compose.yml` publishes none, and
      `docker/sandbox-isolation.pen-test.test.ts` ("opens no port, to the
      internet or to the machine") holds it to that.
      `apps/runner/src/connection.test.ts` refuses an address without TLS.
      `apps/server/src/runners/runners.test.ts` runs the pipeline over the
      one connection, Gateway calls included.
- [x] **AC3, the limits of ADR 0006 and ADR 0008 hold there:** the same tests
      of `docker/sandbox-isolation.pen-test.test.ts` now cover the Runner's
      compose file as they cover AI Office's three.
      `docker/runner/runner-network.pen-test.test.ts` starts two real
      sandboxes on a Runner: each reaches the AI Gateway and the relay, and
      not the internet, the metadata address, the relay's neighbours or the
      other sandbox; and each has the flags of `sandboxHardening`.
      `apps/runner/src/readiness.test.ts`: a machine that cannot hold the
      limits says so, and `packages/orchestrator/src/runners/runners.test.ts`
      gives it no work.
- [x] **AC4, a removed machine can do nothing more, at once:**
      `runners.test.ts` in the server ("ends all a removed Runner holds
      before it is said to be removed") and `runners.pen-test.test.ts`
      ("stops working at once when its Runner is removed").
- [x] **AC5, lost work is put back and never done twice:** in the server's
      `runners.test.ts`, "starts a lost Runner's work again, and refuses its
      late result", "removes its own sandboxes when it cannot reach AI
      Office" and "goes on with the same work after a short break". In the
      orchestrator's, "ends after 2 minutes of silence, and only then".
      `store.test.ts` shows, in memory and in Postgres 18, that a lease ends
      once and its number is never given again.
- [x] **AC6, with no other machine all is as today:** "changes nothing with
      no Runner enrolled", and the tests of the sandbox, the queue and QA
      pass unchanged.

## The PRD's scenarios and pen-test cases

| PRD | Test |
|---|---|
| §5.1 a second machine | `apps/server/src/runners/runners.test.ts`, "runs the next two issues on both machines at once"; `docker/runner/start.test.ts` for the one command |
| §5.2 it loses its network | the same file, "starts a lost Runner's work again, and refuses its late result" |
| §5.3 removed while working | the same file, "ends all a removed Runner holds…" |
| §5.4 none enrolled | the same file, "changes nothing with no Runner enrolled" |
| §5.5 a Mac | the same file, "refuses a Mac with the reason…"; `start.test.ts` |
| §7 the network tests against a Runner | `docker/runner/runner-network.pen-test.test.ts` |
| §7 a used or guessed code | `apps/server/src/runners/runners.pen-test.test.ts`, "a code" |
| §7 an old code | `packages/orchestrator/src/runners/runners.test.ts` and `store.test.ts` |
| §7 a removed Runner's key | `runners.pen-test.test.ts`, "a key" |
| §7 asking about another's work | `runners.pen-test.test.ts`, "learns nothing of another's work…" |

`apps/server/src/runners/runner-program.test.ts` runs the program itself as a
process of its own: it enrols, keeps its key with mode 0600, comes back with
it, and ends once removed.

## Checks

On 2026-12-27, `pnpm typecheck`'s compilers, ESLint and Prettier on every
changed file, and the tests of all that changed, not the whole suite: 76
files and 1,321 tests passed, 4 skipped: the ones that build the
real sandbox images and bring AI Office's whole stack up, which run only when
asked for. Docker and Postgres 18 were there.

## With real Docker

- `docker/runner/runner-network.pen-test.test.ts` passes on Docker, with
  containers, networks and an image of its own that it removes. Its sandbox
  image is a small one made for the test, not one of the three real ones.
- **By hand (2026-12-27):** the `runner` target was built, and the compose
  file started against a small AI Office server on the same machine, over
  `http://host.docker.internal`. It enrolled and connected, published no
  port, said it had no sandbox image, and stopped doing anything once it was
  removed. All of it was removed afterwards.

## Not verified

- A second real machine, and a real Agent's work on one with the real
  sandbox images. Every test ran both ends on one machine.
- A connection through Caddy and TLS.
- A Mac: enrolling one is refused, as settled.
