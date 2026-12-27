# Issue #239: Model Recommendations — verification

Checked on 2026-12-27, on Node 26. No real Model was asked, and the figures are
the tests' own, not a real Floor's.

| Acceptance criterion | Proof |
| --- | --- |
| AC1, settled in a PRD first | `docs/product-requirements-document/model-recommendations.md`, FR-606 to FR-615, committed before the code |
| AC2, 20 finished issues, shown | `model-recommendations.test.ts`: 19 and 20 issues; `model-recommendations-card.test.tsx`: both records shown |
| AC3, expected change | scenario 1 (3 points lower, 65.6% cheaper), in the service and on the card |
| AC4, no change without approval | scenario 1 (reading changes nothing), scenario 2 (approving what does not hold is refused), the card's confirmation, `routes.test.ts` (Owner and CSRF token) |
| AC5, Put back | approving is a `config.changed` of `setups`, which `packages/events/src/put-back.ts` returns through the Agent's own page |
| AC6, too little evidence | scenario 4, and the card |

The other limits (5 points, 30%, a Model without a price) are tested at, above
and below each.

## Not verified

- The card with results in a real browser: it was looked at there only when empty.
