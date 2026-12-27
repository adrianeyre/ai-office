# Production errors are read on a schedule, stripped, and wait for the Owner

Errors in production should come back as work. But anyone who can use the product can cause an error and choose part of its text, and errors carry customers' personal data. So **AI Office reads errors itself, on a schedule, with a read-only token. It keeps only an allow-list of fields, with personal data masked. Each error becomes an issue that no Agent sees until the Owner hands it over.** ([PRD](../product-requirements-document/production-watch.md), FR-449 to FR-462.)

## Considered Options

- **Accept webhooks from the error tracker**: faster, but a new public way in that takes outsiders' text. Five minutes is soon enough for work that waits for the Owner anyway.
- **Give Agents the error tracker as an MCP Server**: possible already, but an Agent would read whole events, personal data included, and nothing would be filed unasked.
- **Keep the whole event and mask what looks personal**: more to debug with, but masking misses things, and what is posted to GitHub cannot be taken back.
- **Start a fix at once**: quickest, but a stranger could then start work, and steer it, by causing an error.
- **Read on a schedule, keep an allow-list, and wait** (chosen).

## Consequences

- Agents get less than a person looking at the error tracker does. The issue links to it, and the Owner adds what is needed in their own words.
- An error takes up to five minutes to appear, so this does not replace alerting.
- The Owner's label approves the quoted text as it was then. It stays quoted, untrusted data in every prompt.
- Another error tracker needs its own reader and allow-list, not a new ADR. Keeping more fields, or starting work without the Owner, does need one.
