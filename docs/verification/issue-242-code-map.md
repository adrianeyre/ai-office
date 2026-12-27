# Issue #242: Code Map: know what uses what in a repository — verification

PRD: [Code Map](../product-requirements-document/code-map.md), FR-627 to
FR-636, with
[ADR 0037](../architectural-decision-record/0037-the-code-map-is-parsed-in-ai-office-and-kept-per-commit.md).
The code is in `packages/orchestrator/src/code-map/`; tests named below are
there too, unless a folder is given.

## Acceptance criteria

| Criterion | Code | Shown by |
| --------- | ---- | -------- |
| **AC1** Settled in a PRD, with an ADR, before any code | The PRD and ADR 0037, committed before the code | The commits' order |
| **AC2** Built without a Model, or sending code out | `parse.ts` (the TypeScript parser alone) in a thread of its own (`worker.ts`, `parser.ts`), from a bare clone (`git.ts`) | None of `code-map/` takes a Model client or makes a request. "does not run: not itself, nor what the repository configures" (`code-map.pen-test.test.ts`) |
| **AC3** TypeScript and JavaScript; other languages keep text matching | `dialectOf` in `facts.ts`; `searchAll` in `review/dependent-code.ts` | `parse.test.ts`; scenario 4 in `review/code-map-loop.test.ts` |
| **AC4** More true uses and fewer false ones than text on known cases | `known-cases.testing.ts`: nine small repositories, their true uses written by hand | `known-cases.test.ts`, whose totals are below |
| **AC5** Dependent Code uses it, in the same prompt budget | `mapped` in `review/dependent-code.ts`; `dependentCodeSection` in `review/prompt.ts`, whose limit is unchanged and counts the notes | Scenarios 1 to 3 in `review/code-map-loop.test.ts`; "keeps its notes within the limit" in `review/prompt.test.ts` |
| **AC6** A failure falls back to text and never holds a review up | `searchAll`'s half of the time left, and its fallback; the parser's 5 seconds a file | Scenario 5 in `review/code-map-loop.test.ts`; "falls back to text when the map takes too long" in `review/dependent-code.test.ts`; `code-map.pen-test.test.ts` |

## The known cases

| Method | True uses found, of 24 | Missed | False uses |
| ------ | ---------------------- | ------ | ---------- |
| Text matching | 17 | 7 | 26 |
| The Code Map | 24 | 0 | 0 |

The cases were chosen for what each method finds hard, so these show which
is better, not how often either is right in a real repository.

## The rest of the PRD

- **FR-629 to FR-631, FR-634** (kept by content, refreshed, how symbols
  changed, limits): `code-map.test.ts`, in memory and in Postgres, and
  `refresh.test.ts`.
- **FR-636** (untrusted): "keeps paths and lines on one line, inside their
  quote, with no credential" and "keeps names Postgres would refuse, or a
  query might run".
- **Production image:** the parser ran, in its thread, from an install made
  as the `Dockerfile` makes it (`--prod --filter "@ai-office/server..."`,
  the sources copied in). The image itself was not built.
- **Size and speed:** AI Office's own repository (1,872 files) took 25
  seconds to map for the first time on a very busy machine, and what uses a
  symbol was then found in under half a second. The first map is made in the
  background as AI Office starts. A review that comes before it is done falls
  back to text, and what it parsed is kept.
