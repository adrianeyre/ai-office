# PRD: Model recommendations

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner: issue #239 (2026-12-27) |
| **Label** | `prd:model-recommendations` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Model Recommendation |

## 1. Summary

AI Office suggests the cheapest Model that does a Role's work of one Size, when the Scorecard supports it. The Owner decides.

## 2. Problem

The [Scorecard](./scorecards.md) shows how each Model does. Turning that into a choice, Size by Size, is left to the Owner, who has to weigh cost against results by eye.

## 3. Settled with the Owner

- **How much worse for how much saved:** a merged rate at most 5 percentage points lower, and at least 30% cheaper for each merged issue.
- **When to suggest a Coder Trial first:** when a cheaper Model for a coder has fewer than 20 finished issues of that Size on the Floor.
- **Evidence:** at least 20 finished issues of that Size behind each Model compared.
- **The Owner approves every change.**

## 4. Non-goals

- **Changing a Model by itself**, on any Floor or by any setting.
- **Asking a Model for its opinion.** Recommendations are sums over the Scorecard.
- **Pooling Floors.** A Model that does well on one repository says little about another.

## 5. Key scenarios

1. **A clear saving.** On small issues, today's Model merged 38 of 40 at $0.90 each, and another merged 23 of 25 at $0.31. AI Office recommends it for small issues: 3 points lower and 66% cheaper. The Owner approves, and only small issues change.
2. **Not good enough.** Another Model is 80% cheaper but 12 points lower. Nothing is recommended.
3. **A Model with no record.** A cheaper coder Model has finished 4 small issues. AI Office suggests a Coder Trial, and changes nothing.
4. **Too little evidence.** The Floor has finished 9 large issues. The card says that 11 more are needed.
5. **Put back.** The Owner regrets the change and puts the Model back from the Activity Feed.

## 6. Functional requirements

- **FR-506 (what is compared):** for each Floor, each Agent that works a Stage and each Size it takes, the Models that finished issues of that Size in that Role on that Floor, from the Scorecard's own records. A finished issue was merged, closed or handed to the Owner.
- **FR-507 (enough evidence):** today's Model and the recommended one each need at least 20 finished issues of that Size. The card shows how many each has, and how many merged.
- **FR-508 (good enough):** the merged rate is at most 5 percentage points below today's, and the estimated cost of a merged issue is at least 30% below. Of those that qualify, the cheapest is recommended. A Model without a price is never recommended.
- **FR-509 (expected change):** each gives the expected change in cost for a merged issue, in percent and money, and in merged rate, in points.
- **FR-510 (a trial first):** when none qualifies and a cheaper Model for a coder has fewer than 20 finished issues of that Size there, the card suggests a [Coder Trial](./coder-trials.md) with it instead, and offers no change.
- **FR-511 (nothing to say):** with too little evidence it recommends nothing, and says how many more issues are needed.
- **FR-512 (approving):** nothing changes until the Owner approves. Approving changes the Model for that Size alone, and works again only if the figures still hold when the Owner approves.
- **FR-513 (Put back):** an approved change can be Put back, as any setting.
- **FR-514 (no Model asked):** figures come from the Scorecard, and no Model is called.
- **FR-515 (events):** approving a recommendation is an event in the Activity Feed.

## 7. Verification

- **Unit tests:** the limits at, above and below 20 issues, 5 points and 30%; a Model with no price.
- **Orchestrator scenarios:** 1 to 5 in §5.
- **Component tests:** the card with a recommendation, a suggested trial and too little evidence.

## 8. Split into issues

1. Work the recommendations out (FR-506 to FR-511, FR-514).
2. Show, approve and Put back (FR-509, FR-512, FR-513, FR-515).
