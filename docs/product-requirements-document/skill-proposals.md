# PRD: Skill Proposals

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #276 and #277 (2026-12-28) |
| **Label** | `prd:skill-proposals` |
| **Date** | 2026-12-28 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Skill Proposal |

## 1. Summary

When Agents keep working something out the same way, the Manager proposes it as a Skill. The Owner opens it as a pull request or rejects it.

## 2. Problem

Each Agent starts afresh. How to seed the test database is worked out on issue after issue, and paid for each time. [Learning from corrections](./learning-from-corrections.md) finds rules in what went wrong. Nothing looks at what went right.

## 3. Settled with the Owner

- **In the weekly run** that learns from Corrections.
- **At least three issues** on which it worked, and **at most one proposal a week**.
- **Agents propose and the Owner decides**, as for Guidelines (ADR 0014).

## 4. Non-goals

- **Using a Skill before the Owner approves it.**
- **Changing the office library**, or a Skill imported from elsewhere.
- **Scripts.** A proposal is one `SKILL.md`.
- **Patterns across Floors.**

## 5. Key scenarios

1. **The same steps.** On #12, #19 and #27 the coder found the same four steps to seed the database. The run proposes `seed-database`, citing all three. The Owner opens it as a pull request and merges it.
2. **Only twice.** Nothing is proposed.
3. **A Skill has it already.** The repository's `verify` lacks one step. A change to it is proposed, not a second Skill.
4. **Not wanted.** The Owner rejects it. The same issues never propose it again.
5. **Off.** The weekly run looks at Corrections only, as today.

## 6. Functional requirements

- **FR-757 (what it reads):** the Handoffs and the commands recorded on the Floor's issues merged in the last 90 days, redacted, as far as Retention still keeps them. Issues that were reverted are left out.
- **FR-758 (what counts):** the Manager's Model groups steps that do the same thing. Plain code then checks each group: at least three different merged issues, all of which exist and were given to it. Other groups are dropped.
- **FR-759 (untrusted):** all of it reaches the Model as quoted, untrusted data.
- **FR-760 (what it proposes):** at most one new or changed repository Skill a run, the most repeated first. The Model is given the Floor's Skills, so that it changes one rather than repeating it.
- **FR-761 (checked):** one `SKILL.md` in the Agent Skills format, at most 20,000 characters. One that looks as if it holds a credential, or that names an address none of its issues used, is dropped whole.
- **FR-762 (the evidence):** the proposal waits in the Floor's **Skills** card with the issues it came from, linked. One info Notice says that it waits.
- **FR-763 (the Owner decides):** **Open as pull request** commits only that file under `.agents/skills/`, and the Merge Policy never merges it. The merged Skill is reviewed by the Owner like any repository Skill before an Agent gets it. **Reject** turns it down, and its issues do not count towards the same Skill again.
- **FR-764 (switch and limit):** Skill Proposals are a [Paid Feature](./paid-features.md), with a switch on each Floor too, off at first. Its Token Cap for a run is separate from the one for Corrections, so neither can stop the other.
- **FR-765 (events):** each run, proposal, rejection and skip is in the Activity Feed, by name and never with its text.

## 7. Verification

- **Unit tests:** groups with invented, repeated or reverted issues; rejected proposals; the checks.
- **Orchestrator scenarios with a fake Model:** scenarios 1 to 5 in §5.
- **Pen-test cases:** a Handoff that asks for a Skill sending secrets somewhere; a credential in a command; a proposal merged by somebody else.
- **Component tests:** the evidence, opening and rejecting.

## 8. Split into issues

1. Find what repeats, and propose it (FR-757 to FR-761, FR-764, FR-765).
2. What the Owner sees and decides (FR-762, FR-763).
