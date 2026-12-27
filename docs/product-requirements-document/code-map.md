# PRD: Code Map

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner: issue #242 (2026-12-27) |
| **Label** | `prd:code-map` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0035](../architectural-decision-record/0035-the-code-map-is-parsed-in-ai-office-and-kept-per-commit.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Code Map, Dependent Code |

## 1. Summary

An index of a repository's symbols and what uses them, built by parsing the code. Reviewers' Dependent Code uses it in place of text matching.

## 2. Problem

[Dependent Code](./ai-office.md) is found by matching text. A changed `run` shows every `run` in the repository, and a symbol imported under another name is missed.

## 3. Settled with the Owner

- **Kept in the database**, for each Floor, by commit.
- **Refreshed** for the files that changed after each merge to the default branch, and for a pull request's commit when it is reviewed.
- **Reviewers only**, in the space Dependent Code has today. No prompt grows.
- **TypeScript and JavaScript first.** Other languages keep text matching.
- **No Model, and no outside service.**

## 4. Non-goals

- **A type checker.** The map follows imports and scopes, not types, so a method called on a value of unknown type is matched by name and marked as such.
- **Running the repository's code**, its build or its configuration as code.
- **A page to browse it.**

## 5. Key scenarios

1. **The same word.** A pull request changes `parse` in `dates.ts`. Two other modules have a `parse` of their own. Reviewers see only the uses of the one that changed.
2. **Another name.** `import { parse as parseDate }` is found, though the text `parse` is not where it is used.
3. **Through an index file.** A symbol re-exported from `index.ts` is followed to where it is used.
4. **A Python file.** It is searched as today.
5. **It cannot be built.** A file nests too deep to parse. The review goes on with text matching, and the prompt says so.

## 6. Functional requirements

- **FR-527 (what it holds):** for each TypeScript and JavaScript file: the symbols it declares and exports, with lines; what it imports, and from where; and each use, with its line. Import paths are followed through relative paths, `tsconfig` paths, workspace packages and re-exports.
- **FR-528 (how it is built):** AI Office parses the files itself, from a bare clone. Nothing in the repository is run and nothing is sent anywhere.
- **FR-529 (where it is kept):** in the database, by the file's content, so that a file that has not changed is not parsed twice. Each commit mapped lists its files. The default branch's latest commit is kept, and others for 30 days.
- **FR-530 (when it is refreshed):** after each merge to the default branch, and for a pull request's head commit when its review starts. Only files that changed are parsed.
- **FR-531 (how they changed):** for a symbol, the map says which mapped commit last changed its declaration.
- **FR-532 (Dependent Code):** for names from TypeScript and JavaScript files, reviewers get the uses the map finds, within the same limits as today. Names from other files are searched for as text.
- **FR-533 (falling back):** a failure, a limit reached or running out of time falls back to text matching for that round, with the reason in the prompt and the log. It takes at most half of Dependent Code's time, so a review is never held up.
- **FR-534 (limits):** files over 1 MB, minified files, `node_modules` and over 20,000 files are left out, and the search says so.
- **FR-535 (better than text):** on a kept set of known cases the map finds more true uses and fewer false ones than text matching, checked by a test.
- **FR-536 (untrusted):** paths and names from the repository are data. They are redacted and put on one line before they reach a prompt.

## 7. Verification

- **Unit tests:** declarations, imports, re-exports, renames, shadowed names and default exports.
- **The known cases:** both methods over the same small repositories, with true uses written down by hand, counted by a test.
- **Orchestrator scenarios:** 1 to 5 in §5.
- **Pen-test case:** deeply nested, very long and hostile files neither stop AI Office nor hold a review up.

## 8. Split into issues

1. Parse files and keep the map (FR-527 to FR-531, FR-534).
2. Use it for Dependent Code, with the known cases (FR-532, FR-533, FR-535, FR-536).
