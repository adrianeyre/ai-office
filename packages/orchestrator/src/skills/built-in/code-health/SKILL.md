---
name: code-health
description: "A Sweep: read the repository's own checks (types, lint, dead code, dependency age) where it has them, into a short list of the worst problems. Run it as /code-health; the Manager files at most 10 issues labelled sweep:code-health and changes nothing."
---

# Code health

AI Office's own Skill, a Sweep. A Sweep audits the Floor's repository for one kind of upkeep and files what it finds as issues that wait for the Owner. It never changes the repository, and nothing works its issues until the Owner hands them over.

## What to look for

Use the checks the repository already has, as its scripts, configuration and CI define them. Don't bring in a tool it doesn't use.

- **Types.** Errors from the type checker, and the places that silence it (`any`, `@ts-ignore`, `# type: ignore`, unchecked casts) where a real type would be simple.
- **Lint.** Rules the repository turns on that its code breaks, and rules it switched off in one file to get past them.
- **Dead code.** Exports nothing imports, files nothing reaches, branches that can't run, feature flags that are always on or off.
- **Dependency age.** Dependencies several major versions behind, deprecated or unmaintained, or with a known vulnerability, as the lock file and the package manager's own audit show.

Then rank what you found by how much it would hurt: a type hole in code that handles money or credentials ranks above an unused helper.

## What to file

At most 10 issues: the worst problems, not every warning. Group many instances of one problem in one issue. Each issue says:

- **What it found**: the problem in a sentence.
- **Where**: the files, and the command whose output shows it.
- **Why it matters**: what could go wrong, or what it costs to leave.
- **The smallest fix**: the least change that removes it.

When a check can't be run in your read-only clone, say so in the issue, and file only what you can show from the code itself.
