# AI Office

[![CI](https://github.com/adrianeyre/ai-office/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/adrianeyre/ai-office/actions/workflows/ci.yml?query=branch%3Amain)
[![Coverage](https://codecov.io/gh/adrianeyre/ai-office/graph/badge.svg?branch=main)](https://codecov.io/gh/adrianeyre/ai-office)
[![Release](https://github.com/adrianeyre/ai-office/actions/workflows/release.yml/badge.svg?branch=main)](https://github.com/adrianeyre/ai-office/actions/workflows/release.yml)
[![Pages](https://github.com/adrianeyre/ai-office/actions/workflows/pages.yml/badge.svg?branch=main)](https://github.com/adrianeyre/ai-office/actions/workflows/pages.yml)
[![Latest release](https://img.shields.io/github/v/release/adrianeyre/ai-office?sort=semver)](https://github.com/adrianeyre/ai-office/releases/latest)
[![Node](https://img.shields.io/badge/node-%3E%3D26-339933?logo=node.js&logoColor=white)](package.json)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D12-F69220?logo=pnpm&logoColor=white)](package.json)
[![Conventional Commits](https://img.shields.io/badge/Conventional%20Commits-1.0.0-FE5196?logo=conventionalcommits&logoColor=white)](https://www.conventionalcommits.org)
[![semantic-release](https://img.shields.io/badge/semantic--release-conventionalcommits-e10079?logo=semantic-release)](https://github.com/semantic-release/semantic-release)

A 3D office where AI agents work your GitHub issues. Each repository is a
floor, each floor has a manager and a team of agents (coder, reviewer, QA,
docs, designer), and you can click a monitor to see what an agent is doing,
open the whiteboard to read the plan, or tell a manager "complete issues 1 to
5", or simply ask it for a change: it files the issues and adds contractors
to the team for the work. A built-in load balancer spreads the agents' requests across your AI
accounts (Claude, ChatGPT/Codex, Grok and more, or your own models through
Ollama), with token caps per office, floor and agent.

[![The Office](docs/images/office.png)](docs/guide/screenshots.md)

## Website

The project website,
[ai-office.adrianeyre.co.uk](https://ai-office.adrianeyre.co.uk), shows
what AI Office does, with a quick start for Windows, macOS and Linux and a
full setup guide. Its source is [`site/`](site/); `pnpm site:build`
assembles it in `site/dist/`, and the **Pages** workflow
(`.github/workflows/pages.yml`) publishes it on each push to `main` that
changes it.

## review-loop

[review-loop.adrianeyre.co.uk](https://review-loop.adrianeyre.co.uk) is
the website for **review-loop**, a Claude Code skill that reviews and fixes
GitHub pull requests through AI Office. One Model reviews a pull request
and posts inline findings, marked `must-fix` or `nit`; a second Model fixes
them, replies to each and pushes a commit. The loop repeats until the
reviewer approves, or hands the pull request to you with a
`needs-human-review` label after 10 rounds. Each round also has a security
review, whose exploitable findings are `must-fix`, and lists outdated
dependencies, which never block approval. It
never merges, closes or force-pushes.

Every Model call goes through AI Office's [AI Gateway](docs/guide/ai-gateway.md),
so either role can use any of your AI Accounts. It needs a running AI
Office and an Owner tool's Gateway Key (`aio_gk_…`); if Claude
Code already uses AI Office, it uses the same settings. The website covers
installing it, running it on one pull request, a repository or an
organisation, and its settings.

## Quick start

You need Node **26** or later, pnpm **12** or later and Docker.

```bash
pnpm install
pnpm dev        # Postgres, the schema, the sandbox images, the server and the web app
```

AI Office then runs at `http://localhost:3045`: the web app, its `/api`
and the AI Gateway at `/v1`. [Running AI Office](docs/guide/running.md)
walks through the first run step by step, and through running it all with
`docker compose`. Every command, the tests and the screenshot tests are in
[Developing AI Office](docs/guide/development.md).

## Deploying and upgrading

To run AI Office for real, use docker compose (see
[Running AI Office with docker compose](docs/guide/running.md#running-ai-office-with-docker-compose),
or [Deploying to EC2](docs/processes/deploying-to-ec2.md) for a whole
server with HTTPS). After that, each upgrade is one command, run from your
clone:

```bash
git switch main
pnpm redeploy --pull   # add --yes to skip the question
```

`pnpm redeploy` refuses uncommitted changes and branches other than `main`.
AI Office is in production, so a new version that changes the database
schema ships with a migration, and your data is kept
([ADR 0020](docs/architectural-decision-record/0020-migrations-are-back-now-ai-office-is-in-production.md)).
It:

1. backs the database up to `~/ai-office-backups`
2. builds the images while the old app keeps serving
3. swaps in the new app, which migrates the database as it starts, and
   waits until it's healthy

If the new app fails, the script puts the previous image back. See
[Redeploying](docs/guide/running.md#redeploying-pnpm-redeploy).

AI Office can also back itself up every day, encrypted with a passphrase of
your own, to S3-compatible storage or a folder, and restores each Backup in
a test before it counts. Set it up in General Settings, and put one back with
`pnpm restore`. See [Backups](docs/guide/running.md#backups).

## How it works

- **Floors and Agents.** Each Floor is a repository with a Manager and a
  team; every Agent but the Manager fills a Role on one of four Stages
  (work, review, QA and docs), and an issue moves
  `needs-work → needs-review → needs-qa → needs-docs → ready-to-merge`.
  See [Roles, Stages and Floor Templates](docs/guide/roles-and-templates.md).
- **Floor Templates.** A Floor starts from a template: Development, Blank,
  Online store, Website & marketing, Content & blog, Documentation, Design
  system, Data & analytics, Infrastructure, Mobile app, and Local, a team
  on the Owner's own Models through Ollama. The Owner can make their own.
- **The AI Gateway.** One endpoint for every Agent and your own tools,
  balancing requests across your AI Accounts, with Token Caps, analytics
  and request history. See [The AI Gateway](docs/guide/ai-gateway.md).
- **Seeing a change.** Each pull request shows its screens before and
  after, and **Open preview** runs its branch for you to try. See
  [Visual Evidence](docs/guide/issue-pipeline.md#visual-evidence) and
  [Previews](docs/guide/issue-pipeline.md#previews).
- **The issue pipeline.** Intake, triage, sandboxes, review, QA, the
  designer, docs, the Merge Policy and the Manager's watchdog. See
  [The issue pipeline](docs/guide/issue-pipeline.md).
- **Guidelines, Specs and Hooks.** Steer Agents up front rather than
  only in review. **Guidelines** are your rules for a repository, kept in
  its `.agents/guidelines/`; Agents follow only the versions you approved,
  each task gets those that apply to its Stage, files and labels, and
  Agents can propose new ones but never change them. **Specs**, written
  with `/spec`, agree a feature's requirements (numbered Acceptance
  Criteria), design and tasks with the Manager phase by phase; the tasks
  become issues and an approved Batch, reviewers and QA work to the Spec,
  QA proves each criterion with a test, and the Wrap-up says where the
  work departed from the design (`/spec amend` brings it up to date).
  **Hooks** have an Agent run one of the Floor's Skills when an event you
  chose happens, such as a pull request touching `**/*.sql`, bounded by
  runs an hour. See
  [Guidelines, Specs and Hooks](docs/guide/guidelines-specs-and-hooks.md).
- **Scorecards, Sizes, Owner-only Paths and Recurring Goals.** The
  **Scorecard** on Analytics shows how each Agent's, Role's and Model's
  work turned out (issues merged, Review Loop rounds, QA failures, stalls,
  hand-offs to you) and what each merged issue cost; each Agent's card
  gives its line for the last 30 days. Triage gives each issue a
  **Size**, and each Agent takes only the Sizes you choose, so small
  issues can go to cheaper Models. **Owner-only Paths** and a
  changed-lines limit keep chosen pull requests from being merged
  automatically. A **Recurring Goal** is a Goal saved with a schedule,
  such as "every Monday, find modules without tests and file issues",
  whose Plan waits for your approval. See
  [The Scorecard](docs/guide/ai-gateway.md#the-scorecard),
  [Size](docs/guide/issue-pipeline.md#size), [the Merge
  Policy](docs/guide/issue-pipeline.md#the-merge-policy) and
  [Recurring Goals](docs/guide/batches-and-memory.md#recurring-goals).

## Screenshots

| | |
| --- | --- |
| **A Floor**<br>[![A Floor](docs/images/office-floor.png)](docs/images/office-floor.png) | **An Agent's live view**<br>[![An Agent's live view](docs/images/agent-live-view.png)](docs/images/agent-live-view.png) |
| **Gateway requests**<br>[![Gateway requests](docs/images/gateway-requests.png)](docs/images/gateway-requests.png) | **Notice Board**<br>[![Notice Board](docs/images/notice-board.png)](docs/images/notice-board.png) |

Every screenshot, with what it shows, is in
[Screenshots](docs/guide/screenshots.md). `pnpm screenshots` takes them
again.

## The guide

How AI Office works, part by part, is in [`docs/guide/`](docs/guide/README.md):

| Guide | What it covers |
| --- | --- |
| [Developing AI Office](docs/guide/development.md) | Requirements, every `pnpm` command, the tests, the end-to-end and scene screenshot tests, and working on AI Office with Sandcastle. |
| [Roles, Stages and Floor Templates](docs/guide/roles-and-templates.md) | An overview of the Role library, the four Stages and the built-in and the Owner's own Floor Templates. |
| [Screenshots](docs/guide/screenshots.md) | Every page of AI Office, as `pnpm screenshots` takes it. |
| [Running AI Office](docs/guide/running.md) | Running AI Office in development, with docker compose, redeploying with `pnpm redeploy`, the server's first run and sign-in, freeing storage, retention, and configuration export and import. |
| [The AI Gateway](docs/guide/ai-gateway.md) | The built-in AI Gateway: its endpoints, prices, Spend Caps, analytics, request history, Gateway Keys, MCP Servers, AI Accounts, the outbound proxy, the Decision Model and AI Providers. |
| [Floors and Agents](docs/guide/floors-and-agents.md) | Floors and Floor Templates (the built-in ones and the Owner's own), Agents and their editors, the Role library, Token Caps and the Git identity. |
| [Quality gates](docs/guide/quality-gates.md) | Test Strength, the Risk Score, Regression Budgets, the Quarantine of flaky tests and Exploratory QA. |
| [The issue pipeline](docs/guide/issue-pipeline.md) | From issue to merged pull request: intake, triage, sandboxes, reviews, QA, the designer, docs, the Merge Policy and the Manager's watchdog. |
| [GitHub, events and the Manager chat](docs/guide/events-and-chat.md) | The GitHub App client, the event bus, the Activity Feed, the Agent live view, the Manager Screen, decisions on a phone, new products, the Manager chat (clearing and compacting it), releases and its Grilling Sessions, and the direct chats with each Agent and the Terminal. |
| [Batches, Plans and memory](docs/guide/batches-and-memory.md) | Batches and Plans on the whiteboard, the Kickoff and the Wrap-up, and repository, office-wide and Role memory. |
| [Notices, the wall board and Skills](docs/guide/notices-and-skills.md) | The Notice Board, browser notifications, the Communications Agent and its Connections (with Wrap-up reports to Confluence, Notion, Google Docs, Slides and Drive, a work log in Google Sheets and an event per Batch in Google Calendar, through Google sign-in for Google), the wall board and the Skill library. |
| [Guidelines, Specs and Hooks](docs/guide/guidelines-specs-and-hooks.md) | How the Owner steers a Floor's Agents up front: Guidelines, the Owner's rules for a repository that Agents follow only as the Owner approved them; Specs, a feature's requirements, design and tasks agreed phase by phase with `/spec`; Hooks, the Owner's own rules that have an Agent run one of the Floor's Skills when a chosen event happens. |
| [Reaching the Owner](docs/guide/reaching-the-owner.md) | The optional features that can cost money and their limits, Telegram, texts and calls, dictation, Hooks a webhook runs, and Skills proposed from work that repeats. |
| [The web app and the 3D Office](docs/guide/web-app.md) | The company logo, link previews, accessibility, running the web app, the Issues page, the 3D Office and phones. |

## Documentation

| Path                                   | What it is                                      |
| -------------------------------------- | ----------------------------------------------- |
| `GLOSSARY.md`                          | The project's vocabulary; use its terms exactly |
| `docs/product-requirements-document/`  | What AI Office must do                          |
| `docs/architectural-decision-record/`  | Decisions that must not be quietly reversed     |
| `docs/processes/`                      | How work gets done: [setting up the GitHub App and your Floors](docs/processes/setting-up-a-floor.md) (everything GitHub needs, from the test repository and the App to branch protection, labels and intake), [deploying to EC2](docs/processes/deploying-to-ec2.md) (HTTPS with Caddy, access, backups and upgrades), [adding a Runner](docs/processes/adding-a-runner.md) (another machine for sandboxes) and [running Sandcastle](docs/processes/running-sandcastle.md) |
| `docs/guide/`                          | [How AI Office works](docs/guide/README.md), part by part |
| `docs/pen-testing/`                    | [The pen-testing round](docs/pen-testing/README.md): the pen-test stack, its triage runbook and assessments |
| `docs/images/`                         | The README's screenshots (`pnpm screenshots`)   |
| `docs/reference/`                      | Reference specs, such as the art direction      |
| `templates/`                           | The built-in [Floor Templates](docs/guide/floors-and-agents.md#floor-templates), their Roles and Skills |
