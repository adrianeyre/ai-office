# Deployments

AI Office deploys what it merges by starting your repository's own GitHub
Actions workflow. Staging can follow each merge. Production, and every
rollback, waits for your approval. It holds no credential of the place you
deploy to: those stay in GitHub
([Deployments PRD](../product-requirements-document/deployments.md),
[ADR 0031](../architectural-decision-record/0031-ai-office-starts-the-repositorys-own-deployment-workflow.md)).
What happens once a commit is live is in
[After the release](after-the-release.md).

- [Setting it up](#setting-it-up)
- [What the workflow needs](#what-the-workflow-needs)
- [Changing a workflow you have](#changing-a-workflow-you-have)
- [AI Office cannot see what your workflow does](#ai-office-cannot-see-what-your-workflow-does)
- [GitHub Environments and their protection rules](#github-environments-and-their-protection-rules)
- [Staging, production and rolling back](#staging-production-and-rolling-back)

## Setting it up

It is off until you choose a workflow, for each Floor.

1. **Give the GitHub App Actions: Read and write**, under the App's
   **Permissions & events**, and accept the change where the App is
   installed
   ([how](../processes/setting-up-a-floor.md#2-create-the-github-app)).
   With access tokens, give the read and write one **Actions**. Without it
   nothing else changes, and Floor Settings says that it is missing. No
   Agent's sandbox is given it.
2. **Put a workflow on the default branch** that takes
   [what AI Office gives it](#what-the-workflow-needs).
3. **Make the Environments** in the repository's **Settings → Environments**,
   such as `staging` and `production`, and put each one's secrets there.
4. In **Floor Settings**, in the Floor's **Deployments** card, choose the
   workflow and name the Environments as the workflow knows them. Leave
   staging empty if you have none. The card names anything the workflow
   lacks.

Configuration export and import keep these settings.

## What the workflow needs

[`examples/deploy.yml`](examples/deploy.yml) is a whole one. Copy it to
`.github/workflows/deploy.yml` and put your own commands in its last step.

| It needs | Because |
| --- | --- |
| `workflow_dispatch` under `on` | That is how AI Office starts it. |
| The input `commit` | The full commit to deploy. GitHub starts a workflow from a branch, so the commit has to be told. |
| The input `environment` | The Environment's name, as you gave it in Floor Settings. If its type is `choice`, both names must be among the options. |
| The input `deployment_id` | AI Office's id for this Deployment. |
| `${{ inputs.deployment_id }}` in `run-name` | AI Office finds its run by it. A run it cannot find has no known end, and never counts as a success. |
| No other required input without a default | AI Office gives these three and no more. |

## Changing a workflow you have

Say that yours deploys to production on each push to `main`:

```yaml
name: Deploy
on:
  push:
    branches: [main]
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: ./deploy.sh production
        env:
          DEPLOY_KEY: ${{ secrets.DEPLOY_KEY }}
```

1. **Replace the trigger.** Take `push` away, or each merge deploys twice:
   once by GitHub and once by AI Office. Put this in its place:

   ```yaml
   on:
     workflow_dispatch:
       inputs:
         commit:
           required: true
           type: string
         environment:
           required: true
           type: choice
           options: [staging, production]
         deployment_id:
           required: true
           type: string
   ```

2. **Name the run**, under `name`:

   ```yaml
   run-name: Deploy ${{ inputs.environment }} ${{ inputs.deployment_id }}
   ```

3. **Give the job its Environment**, beside `runs-on`. This is what brings in
   the Environment's secrets and protection rules:

   ```yaml
   environment: ${{ inputs.environment }}
   ```

4. **Check out the commit you are given.** Without `ref`, the newest commit
   of the branch is deployed, whatever you approved:

   ```yaml
   - uses: actions/checkout@v5
     with:
       ref: ${{ inputs.commit }}
   ```

   Do so in **every** job that checks out the code. The same goes for
   anything that names a version by itself: `${{ github.sha }}`, in an image's
   tag for example, is the branch's newest commit, so use
   `${{ inputs.commit }}`. A workflow that deploys an image built earlier has
   to choose the one built from that commit.

5. **Take the Environment from the input**, as a variable. An input written
   straight into a script would be run as part of it:

   ```yaml
   - run: ./deploy.sh "$ENVIRONMENT"
     env:
       ENVIRONMENT: ${{ inputs.environment }}
       DEPLOY_KEY: ${{ secrets.DEPLOY_KEY }}
   ```

6. **Let one run at a time**, beside `on`, for a run that somebody starts by
   hand on GitHub:

   ```yaml
   concurrency:
     group: deploy-${{ inputs.environment }}
     cancel-in-progress: false
   ```

7. **Merge it to the default branch.** GitHub starts a workflow only once it
   is there. Then choose it in Floor Settings, which says what is still
   missing.
8. **Try it on staging**, and look in the run's log for the commit that was
   checked out.

The workflow file is always the default branch's own, even when an older
commit is deployed. A rollback runs today's workflow on yesterday's code, so
keep it able to deploy both.

## AI Office cannot see what your workflow does

AI Office checks that the workflow **has** the inputs. It cannot see whether
the workflow **uses** them. One that takes `commit` and then deploys the
branch's newest commit looks right to AI Office: the run is green, and AI
Office says that the commit you approved is live when another one is. A
rollback by such a workflow puts the broken code straight back.

So check it yourself, once, and again when the workflow changes. The
example's **Check the commit** step stops a run whose checkout is not the
commit asked for.

GitHub lists each run among the checks of the default branch's newest
commit, whichever commit it deploys. AI Office leaves those out when it
judges that commit, so a failed Deployment neither breaks the branch nor is
re-run by [Merge Watch](issue-pipeline.md#merge-watch).

A Deployment has succeeded when its run has. If your
commands can fail and still end well, add a step that asks the deployed
product whether it works.

## GitHub Environments and their protection rules

A GitHub Environment, in **Settings → Environments**, holds secrets that only
its own jobs get, and rules that a job must pass before it starts:

| Rule | What it does | In AI Office |
| --- | --- | --- |
| **Required reviewers** | Somebody you name approves each run on GitHub | The Deployment says **Waiting for GitHub's protection rules** until they do |
| **Wait timer** | The job waits so many minutes | The same, until the time is over |
| **Deployment branches and tags** | Only runs started from these may use the Environment | AI Office starts every run from the default branch, so allow it. Otherwise the run fails |
| **Custom rules**, from a GitHub App | That App decides | The same as required reviewers |

They work only when the job has `environment:`. They need a paid plan on a
private repository.

- **Your approval in AI Office does not pass GitHub's rules**, and AI Office
  never approves a run there. With required reviewers on production, you
  approve twice: once in AI Office, which starts the run, and once on GitHub.
  The Deployment links to its run.
- **A reviewer who refuses** ends the run, and the Deployment has failed.
- **After 60 minutes** without an end, a Deployment that still waits is
  **Unknown**, and a Notice says so. A wait timer has to be shorter than that.

If AI Office is the only way your repository deploys, required reviewers on
production ask you the same thing twice. Keep them if other people can start
workflows on GitHub: AI Office cannot stop those.

## Staging, production and rolling back

**Staging** is deployed by itself once
[Merge Watch](issue-pipeline.md#merge-watch) sees the default branch pass its
checks, or on the merge when there is no CI or Merge Watch is off. A broken
branch is not deployed. While one Deployment runs, only the newest commit
waits.

**Production** is deployed only when you choose **Deploy**, on the Floor or
in the Notice. It is offered for a commit that staging took, or, without
staging, for one that passed its checks. You see every pull request that is
not in production yet, and exactly the commit you were shown is deployed,
whatever has merged since.

**When one fails**, or has no known end, one Notice links to the run and lists
the pull requests in it. For production it also offers **Roll back** to the
last commit that worked there, and shows what that takes out. A rollback runs
the same workflow with the older commit. **It does not undo changes to the
database**: the Notice says which pull requests changed a migration, so check
first that the older code works with the database as it is.

After a rollback, production is not offered again until you choose **I have
seen it**. Staging carries on.

**What is live** is on the Floor: each Environment's commit, since when, and
how many merged pull requests are not in it yet. A merged issue shows which
Environments it has reached. Every start and end is in the Activity Feed. The
workflow's logs stay on GitHub, and are linked.

No chat message, issue or Model's answer can start a Deployment, approve one
or roll one back.
