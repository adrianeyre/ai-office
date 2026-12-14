---
name: ci-audit
description: "A Sweep: audit the GitHub Actions workflows and their recent run times for the slowest path, missing caches, jobs that could run in parallel and runners that cost more than they need to. Run it as /ci-audit; the Manager files at most 10 issues labelled sweep:ci-audit and changes nothing."
---

# CI audit

AI Office's own Skill, a Sweep. A Sweep audits the Floor's repository for one kind of upkeep and files what it finds as issues that wait for the Owner. It never changes the repository, and nothing works its issues until the Owner hands them over.

## What to look for

Read the workflows in `.github/workflows/`, and their recent runs and timings as the GitHub App can read them.

- **The slowest path.** The chain of jobs that decides how long a pull request waits, and the steps in it that take the most time.
- **Missing caches.** Dependency installs, builds and tool downloads that run from nothing every time, where the workflow's setup action or `actions/cache` could keep them.
- **Jobs that could run in parallel.** Jobs chained with `needs:` that don't use each other's output, and one long job that could be split or sharded.
- **Runners that cost more than they need to.** Large or paid runners for light work, matrix entries nobody needs, workflows that run on every push when they only matter for some paths.
- **Wasted runs.** Workflows with no `concurrency` group, so superseded runs keep going, and scheduled workflows that fail every time.

## What to file

At most 10 issues, the biggest saving first. Each issue says:

- **What it found**: the problem in a sentence, with the time or cost it adds where you can tell.
- **Where**: the workflow file and job, and a recent run that shows it.
- **Why it matters**: how much it slows pull requests or costs.
- **The smallest fix**: the change to the workflow, as a short snippet where that helps.

Never suggest weakening a check to make CI faster: dropping tests, skipping a security scan or ignoring failures is not a fix.
