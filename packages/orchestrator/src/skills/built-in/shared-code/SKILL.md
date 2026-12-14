---
name: shared-code
description: "A Sweep: find code repeated across the repository that is worth one shared function or module, only where sharing makes the code simpler. Run it as /shared-code; the Manager files at most 10 issues labelled sweep:shared-code and changes nothing."
---

# Shared code

AI Office's own Skill, a Sweep. A Sweep audits the Floor's repository for one kind of upkeep and files what it finds as issues that wait for the Owner. It never changes the repository, and nothing works its issues until the Owner hands them over.

## What to look for

- **Repeated logic.** The same steps written out in several places: parsing, formatting, validation, retries, error handling, the same query built by hand.
- **Near copies.** Functions or components that differ only in a constant or a name, copied and then edited.
- **Shared code not used.** A helper the repository already has, which some places re-implement instead of calling.

## When sharing is worth it

Only where the shared version would be simpler than the copies. File it when:

- the copies must stay the same: a fix to one would be needed in all;
- the shared function has a clear name and a small interface;
- there are at least three copies, or two large ones.

Don't file it when the copies only look alike, would need flags or callbacks to cover their differences, or belong to parts of the repository that should stay independent. Two short copies are often better than one clever abstraction.

## What to file

At most 10 issues, the most worthwhile first. Each issue says:

- **What it found**: what is repeated, in a sentence.
- **Where**: each copy, as paths and the function or component names.
- **Why it matters**: what goes wrong when the copies drift apart, or what it costs to change them all.
- **The smallest fix**: where the shared function or module would live, its name and its signature, and which copies would call it.
