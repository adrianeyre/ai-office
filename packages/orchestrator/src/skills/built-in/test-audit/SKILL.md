---
name: test-audit
description: "A Sweep: audit the repository's tests for ones that check nothing a user could observe, duplicate tests, and the test-only code they keep alive. Run it as /test-audit; the Manager files at most 10 issues labelled sweep:test-audit and changes nothing."
---

# Test audit

AI Office's own Skill, a Sweep. A Sweep audits the Floor's repository for one kind of upkeep and files what it finds as issues that wait for the Owner. It never changes the repository, and nothing works its issues until the Owner hands them over.

## What to look for

- **Tests that check nothing a user could observe.** A test that asserts on private state, on how a function is called rather than what it returns, on a mock it set up itself, or on a snapshot nobody reads. A test whose assertions would still pass if the code under test were deleted.
- **Duplicate tests.** Two or more tests that set up the same thing and assert the same outcome, in one file or across files, often after a refactor moved code.
- **Test-only code.** Exported functions, flags, parameters or whole modules used only by tests, kept alive by tests of themselves.
- **Tests that never run.** Skipped tests (`skip`, `xit`, `@Ignore`) with no reason or a reason that no longer holds, and test files no test runner's pattern picks up.

Read the test runner's configuration first, so you know which files are tests and how they run. Prefer the repository's own words for things: its test helpers, its folders, its glossary.

## What to file

At most 10 issues, the most valuable first. Group many instances of one problem in one issue rather than filing each. Each issue says:

- **What it found**: the problem in a sentence.
- **Where**: the files and test names, as paths from the repository's root.
- **Why it matters**: what the test costs (time, false confidence, code kept alive) or what it misses.
- **The smallest fix**: what to delete, merge or change, and what to assert instead where a test should stay.

File nothing you are not sure of. A test that looks redundant but guards a bug fixed before is worth keeping: say so rather than filing it.
