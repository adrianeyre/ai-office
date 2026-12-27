# PRD: Regression Budgets

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #237 (2026-12-27) |
| **Label** | `prd:regression-budgets` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Outline** | [Later features: waves 2 to 4](./later-features-waves-2-to-4.md), section 1 |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Regression Budget |

## 1. Summary

AI Office measures what a pull request does to bundle size, accessibility and page speed, against the default branch. Growth past the limit, or a new accessibility violation, sends it back to the coder with the cause.

## 2. Problem

A pull request can pass every test and still make the product larger, slower or harder to use. Nobody notices one such change, and after twenty of them the product is worse.

## 3. Settled with the Owner

Settled on 2026-12-27:

- **How large a change counts:** a bundle that grows by more than 5% **and** more than 10 kB, gzipped, or any new serious or critical accessibility violation. The bundle limits can be changed for each Floor.
- **Which pages:** a list for each Floor of up to 10 paths, starting with `/`.
- **When page speed may block:** never by itself. After 20 measured pull requests, a Floor's Owner may turn blocking on.
- From the outline: the comparison is with the default branch, never a fixed target, and page speed is measured several times.

## 4. Non-goals

- **Pages behind a sign-in.** Only pages the app serves without one are measured.
- **Measuring production.** Everything is built and run in a sandbox.
- **Mobile apps**, and bundles that are not JavaScript, CSS or WebAssembly.

## 5. Key scenarios

1. **Too large.** PR #30 adds a date library. The bundle grows from 180 kB to 214 kB. QA's round fails: "Bundle size grew by 34 kB (18.9%), past 5% and 10 kB", naming `assets/index.js`.
2. **A new violation.** PR #31 adds an icon button without a name. The round fails, naming the page, the rule and the element. The 12 violations the default branch already has are not counted.
3. **Slower.** PR #32 makes `/` 400 ms slower. QA's comment warns, and the pull request moves on.
4. **No web page.** A library's Floor has a build and no Start command. Its bundle is measured, and the result says there is no web page to measure.
5. **It cannot be measured.** The build fails on the default branch. The result says so and blocks nothing.

## 6. Functional requirements

- **FR-525 (the setting):** off on every Floor until its Owner turns it on. It needs a QA Agent, and either a build command with the folder it builds to, or the Start command and Port that Previews use. Floor Settings says which is missing.
- **FR-526 (when, and against what):** in the QA Stage, before QA reports. The pull request's head is compared with the commit of the default branch it was made from, so what others merged since is never counted against it.
- **FR-527 (pages):** a list for each Floor of 1 to 10 paths, `/` by default. The same pages are measured on both sides.
- **FR-528 (bundle size):** the total gzipped size of the `.js`, `.mjs`, `.css` and `.wasm` files the build leaves in its folder. It blocks when it grows by more than the percentage **and** more than the size, 5% and 10 kB by default.
- **FR-529 (what caused it):** a blocked bundle names the files that grew most, matched without the hash in their names. A blocked page names the page, the rule and the element.
- **FR-530 (accessibility):** each page is checked with axe-core. A serious or critical violation the default branch's page does not have blocks. A page the default branch does not have starts with none.
- **FR-531 (page speed):** each page is loaded 5 times on each side and the medians compared. A page slower by more than 20% **and** more than 200 ms gives a warning.
- **FR-532 (when speed may block):** after 20 pull requests on the Floor have had their page speed measured, the Owner may let it block. Until then the setting cannot be turned on, and says how many there are.
- **FR-533 (blocking):** what blocks fails the QA round, and the coder's Handoff names it with its cause. It counts toward QA's Round Cap like any other failure.
- **FR-534 (the same verdict):** the result is kept for the head, the commit compared with and the settings. The same three are never measured again, so an unchanged commit always gets the same verdict.
- **FR-535 (not measured):** what cannot be measured says why and never blocks. A Floor without a Start command and Port says there is no web page to measure.
- **FR-536 (where, and shown):** both sides are built and run on throwaway copies, as Planted Breaks are ([Test Strength](./test-strength.md), FR-417): no GitHub token, no Git remote, and the sandbox's network rules unchanged. The result is in QA's comment, on the pull request's page and in the Activity Feed. It uses no tokens.

## 7. Verification

- **Unit tests:** each limit at, below and above it; hashed file names; violations the default branch already has; a page only one side has.
- **Orchestrator scenarios:** 1 to 5 in §5, and the same commit measured twice.
- **Sandbox test:** a small app built, served and measured on both sides.

## 8. Split into issues

1. The settings, and bundle size with its causes (FR-525, FR-526, FR-528, FR-529, FR-533 to FR-536).
2. Accessibility (FR-527, FR-530).
3. Page speed, warning first (FR-531, FR-532).

All three were built together in #237.
