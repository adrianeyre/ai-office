# The AI Office guide

How AI Office works, part by part. Start with the [README](../../README.md)
for an overview, and [Developing AI Office](development.md) for requirements
and getting started.

| Guide | What it covers |
| --- | --- |
| [Developing AI Office](development.md) | Requirements, every `pnpm` command, the tests, the end-to-end and scene screenshot tests, and working on AI Office with Sandcastle. |
| [Roles, Stages and Floor Templates](roles-and-templates.md) | An overview of the Role library, the four Stages and the built-in and the Owner's own Floor Templates. |
| [Screenshots](screenshots.md) | Every page of AI Office, as `pnpm screenshots` takes it. |
| [Running AI Office](running.md) | Running AI Office in development, with docker compose, redeploying with `pnpm redeploy`, the server's first run and sign-in, freeing storage, retention, daily Backups and `pnpm restore`, and configuration export and import, and Doctor, which says what is wrong with an installation. |
| [The AI Gateway](ai-gateway.md) | The built-in AI Gateway: its endpoints, prices, Spend Caps, analytics, request history, Gateway Keys, MCP Servers, AI Accounts, the outbound proxy, the Decision Model and AI Providers. |
| [Floors and Agents](floors-and-agents.md) | Floors and Floor Templates, Agents and their editors, the Role library, Work Hours, Token Caps and the Git identity. |
| [The issue pipeline](issue-pipeline.md) | From issue to merged pull request: intake, triage, the Headroom Check, sandboxes, reviews, QA, the designer, docs, the Merge Policy and the Manager's watchdog. |
| [Quality gates](quality-gates.md) | Test Strength, the Risk Score, Regression Budgets, the Quarantine of flaky tests and Exploratory QA. |
| [Deployments](deployments.md) | Deploying what merged with the repository's own workflow: what the workflow needs, an example, GitHub's protection rules, production on the Owner's approval and rolling back. |
| [After the release](after-the-release.md) | Production Watch and Sentry's errors, Staged Rollouts with Unleash, and Outcome Checks. |
| [GitHub, events and the Manager chat](events-and-chat.md) | The GitHub App client, the event bus, the Activity Feed, the Agent live view, the Manager Screen, decisions on a phone, new products, the Manager chat (clearing and compacting it), releases and its Grilling Sessions. |
| [Batches, Plans and memory](batches-and-memory.md) | Batches and Plans on the whiteboard, the Forecast, the Kickoff and the Wrap-up, and repository, office-wide and Role memory. |
| [Notices, the wall board and Skills](notices-and-skills.md) | The Notice Board, browser notifications, the Communications Agent and its Connections (with Wrap-up reports to Confluence, Notion, Google Docs, Slides and Drive, a work log in Google Sheets and an event per Batch in Google Calendar, through Google sign-in for Google), the wall board and the Skill library. |
| [Guidelines, Specs and Hooks](guidelines-specs-and-hooks.md) | How the Owner steers a Floor's Agents up front: Guidelines, the Owner's rules for a repository that Agents follow only as the Owner approved them; Specs, a feature's requirements, design and tasks agreed phase by phase with `/spec`; Hooks, the Owner's own rules that have an Agent run one of the Floor's Skills when a chosen event happens. |
| [Reaching the Owner](reaching-the-owner.md) | The optional features that can cost money and their limits, Telegram, texts and calls, dictation, Hooks a webhook runs, and Skills proposed from work that repeats. |
| [The web app and the 3D Office](web-app.md) | The company logo, link previews, accessibility, running the web app, Office Search, the Issues page, the 3D Office and phones. |
