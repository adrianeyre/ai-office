# A quarantined test's failure is ignored, not skipped

The Owner may put a flaky test in Quarantine for a while, so that it stops blocking merges. Something has to make that so in every test runner. So **AI Office leaves the test and the repository as they are, reads the runner's own report, and ignores a failed test check only when every test that failed in it is in Quarantine.** ([PRD](../product-requirements-document/flaky-test-quarantine.md), FR-510 to FR-521.)

## Considered Options

- **Skip the test in the repository**, with a pull request adding `test.skip` or the like: visible in the code, but it needs an editor for each runner. Ending a Quarantine would need a second pull request, so it would not end by itself. It also gives Agents a pattern for skipping tests.
- **Give the runner a flag to leave the test out**: works in a sandbox, but in GitHub's CI it means changing the workflow, which only the Owner may merge.
- **Re-run a failed check until it passes**: needs no decision by the Owner, and hides real faults that show only sometimes.
- **Read the report and ignore the failure** (chosen).

## Consequences

- The test still runs and still shows as failed on GitHub. A check that branch protection requires still has to pass there, so such a pull request goes to the Owner.
- CI must upload a report, and the App needs **Actions** access to read it. Without either, nothing is found and nothing is ignored.
- A report is written by the code under test, so it could be forged to hide another failure. The Owner names which checks count, the job must have exactly one failed step, and a pull request that changes how tests are run or reported already goes to the Owner. What is left is a test that deliberately falsifies its own report, which the reviewers see in the diff.
- Quarantine is kept in AI Office's database, where only the Owner's signed-in requests change it. No Agent has a way to ask for one.
