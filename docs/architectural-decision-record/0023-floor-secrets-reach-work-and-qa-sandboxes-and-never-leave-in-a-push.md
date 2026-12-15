# Floor Secrets reach work and QA sandboxes, and never leave in a push

A sandbox's environment has been a fixed allowlist: the Git identity, a read-only `GH_TOKEN` and the Gateway's address, key and headers (`sandbox/environment.ts`). Everything else, the repository's own `.sandcastle/.env` included, is dropped, and "sandboxes hold no write credentials" is one of the mitigations the pen test relied on. That leaves any repository whose tests need a secret, such as a test database's address or a payment provider's test key, unable to run them, so coders and QA work blind. So **the Owner may give a Floor named Floor Secrets, each ticked for the work Stage, the QA Stage or both, and AI Office injects them into those Stages' sandboxes; a branch whose diff contains a Floor Secret's value is never pushed.**

## Considered Options

- **No secrets in sandboxes**: the strongest position, but tests that need any secret never run, and QA reports them as skipped or fakes them.
- **Read the repository's `.sandcastle/.env`**: no new settings, but the values would live in the repository or on the host, and anyone who can push could change what Agents receive.
- **Proxy secrets through the Gateway**, so the sandbox holds a placeholder: values never reach the Model, but only for HTTP calls AI Office understands, not a database URL.
- **Owner-set Floor Secrets, by Stage, with a push guard and redaction** (chosen).

## Consequences

- Only the Owner sets, changes or deletes a Floor Secret, in Floor settings and its API. Values are encrypted at rest, never shown again after saving, never in configuration or Floor Template export.
- Reviewers have no sandbox and get none; docs and designer Stages get none; a Contractor at a ticked Stage gets them as any Agent would.
- A secret's host is not allowed by having a secret: the Owner still adds it to the Floor's allowed hosts (ADR 0008).
- The Agent can read its environment, so the Floor's Models see the values in its requests. The settings card says so and asks for test-only credentials; the values are redacted from the Activity Feed, logs, Notices, Connections and stored Gateway request bodies, but not from the live request.
- Before AI Office pushes a branch, it checks the diff for every Floor Secret's value; a match refuses the push and raises an action Notice, without showing the value.
- The parent PRD's risk mitigation now reads "sandboxes hold no write credentials, except Floor Secrets the Owner chose", and the pen test's sandbox scope includes them.
