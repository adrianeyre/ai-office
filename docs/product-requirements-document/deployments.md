# PRD: Deployments

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #221 to #226 (2026-12-27) |
| **Label** | `prd:deployments` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **ADR** | [0031](../architectural-decision-record/0031-ai-office-starts-the-repositorys-own-deployment-workflow.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Deployment, Environment |

## 1. Summary

After a merge, AI Office starts the repository's own GitHub Actions workflow to deploy to staging. Production waits for the Owner, and a failed Deployment offers a rollback.

## 2. Problem

AI Office stops at the merge. The Owner then leaves it to deploy, watch the run and remember what is live. "Merged" is mistaken for "working for customers".

## 3. Settled with the Owner

- **Only a GitHub Actions workflow the repository already has.** Credentials stay in GitHub, and no Agent sees them.
- **Staging deploys by itself after a merge. Production always waits for the Owner.**
- **Production needs staging to have succeeded on the same commit**, unless the Floor has no staging.
- **A rollback is prepared, never automatic**, as with reverts ([ADR 0024](../architectural-decision-record/0024-ai-office-prepares-a-revert-and-the-owner-merges-it.md)).
- **It is not a Stage.** It has no Agent and no label, so the four Stages stay as they are ([ADR 0003](../architectural-decision-record/0003-roles-are-data-on-four-fixed-stages.md)).

## 4. Non-goals

- **Writing or changing the workflow.** The guide has an example for the Owner to adapt.
- **Other deployment services**, and storing deployment credentials.
- **Repositories that deploy on every push.** AI Office does not take over a deployment it did not start.
- **Undoing database changes.**

## 5. Key scenarios

1. **The usual path.** PR #31 merges and the default branch is green. Staging deploys. The Owner gets "`web-shop` is ready for production: 3 pull requests", chooses **Deploy**, and is told when it finishes.
2. **Staging fails.** The Notice links the run. Production cannot be deployed at that commit.
3. **Production fails.** The Notice offers **Roll back to `a1b2c3d`**, the last that worked, and warns that database changes are not undone.
4. **Several merges at once.** Two more merge while staging runs. Only the newest is deployed next.
5. **Not set up.** The App lacks its permission. Floor Settings says which one, and nothing else changes.

## 6. Functional requirements

### 6.1 Setting up

- **FR-435 (off by default):** the Owner chooses, per Floor, a workflow file and the Environments: production, and optionally staging. Configuration export and import keep them.
- **FR-436 (what the workflow needs):** it must be started by `workflow_dispatch` and take three inputs: the commit to deploy, the Environment and AI Office's id for the Deployment. GitHub starts a workflow from a branch or tag, not a commit, so the commit must be an input. Floor Settings checks the inputs on the default branch and names any that is missing. The guide says that the workflow must check out that commit, as AI Office cannot see whether it does.
- **FR-437 (permission):** it uses the optional **Actions: read and write** permission Merge Watch uses for re-runs. The permission is never given to a sandbox or an Agent.

### 6.2 Deploying

- **FR-438 (staging):** after a merge, staging deploys the default branch's head once Merge Watch sees it green. A Floor with no CI, or with Merge Watch off, deploys on the merge. A broken default branch is not deployed.
- **FR-439 (production):** only the Owner starts it, in AI Office. **Deploy** is offered for a commit on which staging succeeded, or for a green default-branch commit when there is no staging. It lists every pull request since the last successful production Deployment.
- **FR-440 (that commit):** what is deployed is exactly the commit the Owner was shown, whatever has merged since.
- **FR-441 (one at a time):** each Environment has one Deployment under way. While staging is busy only the newest commit waits. Choosing **Deploy** twice, or restarting, never starts a second one.
- **FR-442 (following it):** AI Office matches the workflow run to its Deployment by its id and follows it to the end. States are waiting, running, waiting on GitHub's own protection rules, succeeded, failed, cancelled and unknown. A run that cannot be matched, or has no end after 60 minutes, is unknown and never succeeded.
- **FR-443 (no Model decides):** Deployments start from plain code or the Owner's choice. The Manager may report on them, and a Model's answer can never start, approve or roll one back.

### 6.3 When one fails

- **FR-444 (told):** a failed or unknown Deployment raises one action Notice, linking the run and listing its pull requests.
- **FR-445 (rollback):** for production, the Notice offers the last commit that deployed successfully there. The Owner sees which pull requests it takes out and a warning when any changed a migration. Approving starts an ordinary Deployment of that commit.
- **FR-446 (after a rollback):** staging carries on. Production is not offered again until the Owner has seen that it was rolled back and why.

### 6.4 Shown

- **FR-447 (what is live):** the Floor shows each Environment's commit, when it was deployed and how many merged pull requests are not live yet. A merged issue shows the Environments it has reached.
- **FR-448 (events):** each start, end, approval and rollback is an event in the Activity Feed. The workflow's logs are linked, never copied.

## 7. Verification

- **Contract tests against the fake GitHub:** starting, matching and following a run; the permission missing; an input missing.
- **Orchestrator scenarios:** 1 to 5 in §5, a restart at each state, and **Deploy** chosen twice at once.
- **Pen-test cases:** a chat message, issue or Model answer that asks for a deployment starts nothing; no sandbox holds the permission.
- **A real run:** the example workflow on the test repository, to staging, production and back.

## 8. Split into issues

1. Choose and check a workflow and its Environments (FR-435 to FR-437).
2. Start and follow a Deployment, to staging after a merge (FR-438, FR-440 to FR-443, FR-448).
3. Production, on the Owner's approval (FR-439).
4. Failures and rollback (FR-444 to FR-446).
5. Show what is live (FR-447).
6. The example workflow and the guide, tried on the test repository (FR-436).
