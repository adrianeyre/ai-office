# Blocking review comments need a Proof, run in the coder's sandbox

On a Floor with **Proofs required** turned on, a reviewer's blocking comment sends a pull request back to the coder only when it carries a **Proof** that holds. A Proof is a failing command or test, with the text its output must contain, or a citation of an approved Guideline or an Acceptance Criterion. Reviewers have no sandbox: they read the diff through model calls. So **AI Office runs the round's Proofs in the coder's sandbox**, on a throwaway copy of the pull request's head. A blocking comment whose Proof is missing, doesn't hold or couldn't run is posted as an **Unproven comment** that doesn't block. Whether a Proof holds is decided by plain rules, not by a model. ([PRD](../product-requirements-document/proofs-plan-checks-and-sweeps.md), FR-152 to FR-159.)

## Considered Options

- **Keep blocking comments as opinions** (today). A reviewer can block on a bug that isn't there. The coder spends a round answering it, and stall detection can only hand the loop to the Owner.
- **Give every reviewer a sandbox.** Each reviewer could run its own Proofs. But that means a sandbox per reviewer per round: more cost, more start-up time, and more network and secret exposure to reason about (ADR 0006, ADR 0008). Reviewers would also need the clone, which they don't have today.
- **Have QA run the Proofs.** QA comes after review, so the Review Loop would already have spent its rounds.
- **Have a model judge whether a comment is right.** This is cheaper, but it's still opinion, only a second one, and it can't be checked afterwards.
- **Run Proofs in the coder's sandbox on a throwaway copy** (chosen). The sandbox already exists, already has the clone and the toolchain, and is already fenced. A failing test that proves a comment is also the coder's regression test.

## Consequences

- **Proofs are code from a model, run in a sandbox.** They run with the sandbox's network rules and limits unchanged, for at most 5 minutes each and 15 per round. They run on a copy that is thrown away, so a Proof never changes the branch. Its output is masked for anything that looks like a credential before it is stored or shown.
- **A broken sandbox would hide every finding.** When every Proof in a round couldn't run, the Owner gets an action Notice, so a broken environment isn't mistaken for a clean review.
- **Some concerns can't be proven by a run.** Guideline breaches and missing Acceptance Criteria are proven by citation, which AI Office checks exists. Other concerns that can't be run (taste, naming, design) become non-blocking. This is deliberate: on these Floors, only what can be shown can block.
- **It's opt-in per Floor.** Content Floors, where nothing can be run, start with it off, and so does every Floor that existed before it. Turning it off restores today's Review Loop exactly.
- **Reviewers are measured on it.** The Scorecard counts each reviewer's Unproven comments and the share of its Proofs that held, so a Model that blocks on imagined bugs shows up.
- **Undoing it is costly once relied on.** Floors that tune their Round Cap and reviewers around Proofs would loop longer without them. Any later change to who runs Proofs needs a new ADR.
