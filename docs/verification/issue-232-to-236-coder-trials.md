# Issues #232 to #236: Coder Trials — verification

Checked on 2026-12-27, on Node 26, with Docker and Postgres 18, on a shared
and heavily loaded machine. No real Model was asked, and no real coder ran.

## What each issue rests on

| Issue | Proof |
| --- | --- |
| #232, qualifying issues | `coder-trials/qualify.test.ts` (real Git, the checks run by a shell, the reasons, the spread across Sizes); `coder-trials.test.ts` scenario 3 (fewer than five) |
| #233, sealed sandbox | `coder-trials/sealed.pen-test.test.ts` (from inside an attempt: Git history, remotes, environment, prompt); `packages/gateway/src/sealed.pen-test.test.ts` (web search and MCP refused by the Gateway); `docker/sandbox-isolation.pen-test.test.ts` and `sandbox/docker-run.pen-test.test.ts` (the sealed relay and its hosts) |
| #234, scoring | `coder-trials/sealed.pen-test.test.ts` (the original passes; doing nothing and cheating fail); `run-tests.test.ts` (a failing test told from a broken sandbox); `coder-trials.test.ts` scenario 5 (the kept diff is redacted) |
| #235, running | `coder-trials.test.ts` scenarios 1 and 4, limits and caps, one at a time behind live work, restart, events |
| #236, results | `coder-trials.test.ts` scenarios 1, 2 and 5; `apps/server/src/coder-trials/routes.test.ts`; `apps/web/src/coder-trials-card.test.tsx`; `agents/any-ai-provider.test.ts` (a Set-up for one Size) |

The store is tested in memory and on Postgres (`coder-trials/store.test.ts`).

## Not verified

- A trial with a real Model, in the real sandbox image.
- The card with results in a real browser: it was looked at there only when empty.
- The scenario tests run the Agent and the tests with this machine's shell and
  real Git, not in Docker.

## Worth knowing

- Memory, Guidelines and the Floor's Secrets are left out of an attempt, so
  tests that need a Secret cannot pass, and their issue does not qualify.
- Package registries stay reachable. A repository that publishes itself could
  hold the change in a later version of its own package (ADR 0033).
