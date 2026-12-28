# PRD: Brief Output

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #282 to #285 (2026-12-28), off at first. The Owner asked for #283 to #285 before #282's figures were known; `pnpm measure:output` gives them once there are finished issues to measure |
| **Label** | `prd:brief-output` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0045](../architectural-decision-record/0045-long-output-is-shortened-in-the-sandbox-and-kept-whole-beside-it.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Brief Output |

## 1. Summary

When an Agent runs the Floor's tests or build, it reads the part that matters: the errors, the start and the end. The whole output is kept in a file beside it.

## 2. Problem

A test run can print thousands of lines to say that one test failed. The Agent pays for them when they arrive, and they stay in its context for the calls that follow. Agent tools cut very long output, but by its length and not by what matters.

How much this costs AI Office is **not known**. Shortening can also cost more than it saves, if it hides the line that explains a failure.

## 3. Proposed

- **Measure first.** It is built only if the output of the Floors' own commands is at least a tenth of coders' input tokens. The Owner sees the figures and decides.
- **Nothing is lost.** The whole output is in a file in the sandbox, and the Agent is told where.
- **Fixed rules, no Model.**
- **Only the Floor's own setup, test and check commands.** Everything else an Agent runs is as it was.
- **Off at first**, for each Floor, until a Coder Trial or the Owner's own use shows that it helps.

## 4. Non-goals

- **Shortening other commands**, files an Agent reads, or an MCP tool's answer.
- **Changing requests in the AI Gateway.**
- **Rules for each test framework.**
- **AI Office's own runs**, such as Proofs, Test Strength and a Coder Trial's hidden tests. They keep everything they keep today.

## 5. Key scenarios

1. **One failure in thousands.** 4,000 lines, with one failed test in the middle. The Agent reads that failure with the lines around it, the start and the summary at the end.
2. **It needs more.** The Agent searches the whole output in its file. The tests are not run again.
3. **A short run.** 60 lines are shown as they are.
4. **It is stopped.** The command runs out of time. What it had printed is shortened and shown, and it still counts as stopped.
5. **Not worth it.** The measurement finds 3%. The figures are written down and nothing more is built.

## 6. Functional requirements

### 6.1 Measuring

- **FR-776 (what is measured):** over at least 20 finished issues on at least two Floors, or all there are: the share of coders' input tokens that is command output, how much of that is from the Floor's own commands, and how often it is sent again. It reads what AI Office already keeps, and keeps nothing more.
- **FR-777 (the decision):** the figures are put to the Owner on the issue. FR-778 to FR-787 are built only if the Owner says so.

### 6.2 Shortening

- **FR-778 (the command):** each sandbox image has a command, `brief`, that runs another and prints its Brief Output. It works the same for Claude Code, Codex and opencode.
- **FR-779 (the same result):** the command runs once, unchanged, in the same folder and environment. Its exit code is `brief`'s own. A signal is passed on.
- **FR-780 (when):** output of at most 200 lines and 16,000 characters is printed as it is.
- **FR-781 (what is kept):** else the first 20 lines, the last 80, and lines that look like an error, a failure or a warning, each with 3 lines either side. Colour codes and redrawn progress lines go, and a line repeated in a row is given once with its count. With too many to fit, errors come before warnings and earlier before later.
- **FR-782 (what is left out is said):** each gap says how many lines it leaves out. The end says how many there were, how many are shown, and the file with all of them.
- **FR-783 (the whole output):** is in a file outside the clone, so it cannot be committed, readable only in that sandbox and gone with it. It is at most 50 MB, and says so when it is cut.
- **FR-784 (when it goes wrong):** if shortening fails, the output is printed as it is. It never turns a pass into a failure, or a failure into a pass.

### 6.3 Using it

- **FR-785 (given to Agents):** on a Floor where it is on, prompts give the Floor's commands through `brief`, and say that the whole output is in the file and that any command may be run without it.
- **FR-786 (the switch):** **Brief Output**, in Floor Settings, is off at first and included in configuration export. The Floor's page shows about how many tokens it saved and how often an Agent opened the file or ran the command again without it.
- **FR-787 (comparing):** a Coder Trial's Set-ups can differ in having it on or off, so that the Owner sees issues passed beside tokens used.

## 7. Verification

- **Unit tests:** the rules, on real output of passing and failing runs of Vitest, Jest, pytest, Go's tests, TypeScript and a Docker build; one enormous line; output that is not text.
- **Every failure is shown:** in each failing sample, the line that names the failure is in the Brief Output.
- **Integration tests:** scenarios 1 to 4 in §5, in each sandbox image.
- **Pen-test cases:** a planted credential in output is redacted wherever it was before; a file name or line that carries terminal codes or shell characters; a link put where the file goes.

## 8. Split into issues

1. Measure, and decide (FR-776, FR-777).
2. The command (FR-778 to FR-784).
3. Giving it to Agents, and the switch (FR-785, FR-786).
4. Comparing in a Coder Trial (FR-787).
