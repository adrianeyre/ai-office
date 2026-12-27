# Quality gates

What AI Office measures of a pull request, beyond its reviews and its tests:
[Test Strength](#test-strength), the [Risk Score](#risk-score),
[Regression Budgets](#regression-budgets), the
[Quarantine of flaky tests](#flaky-tests) and
[Exploratory QA](#exploratory-qa).

Each is in the Floor's settings. A new Floor, and every Floor from before,
starts with all of them off, and nothing in how its pull requests move
changes until you turn one on. The Risk Score alone is worked out
everywhere, and only shown.

What was found is on the pull request's own page in AI Office, in QA's
comment on GitHub, and in the Activity Feed. No setting asks a Model to
judge: plain code measures and decides. Exploratory QA's Model chooses what
to try, and plain code says what broke.

## Test Strength

Passing tests say little if they would pass on broken code. Once the
Floor's tests pass on the pull request, and before QA reports, AI Office
plants up to 30 small breaks in the lines it adds or changes, one at a
time, and runs the **Test command** on each. The share the tests notice is
its **Test Strength**, such as "18 of 20".

**The three settings:**

| Setting | What happens |
| --- | --- |
| **Off** (the default) | QA works exactly as before. |
| **Report only** | QA's comment lists the result and each break no test noticed. QA is asked to add tests for them. The pull request moves on whatever is left. Turning Test Strength on starts here. |
| **Required** | A break left unnoticed, without a reason QA gives, fails the round of QA. The coder's Handoff names each line and break. The round counts toward QA's Round Cap like any other. |

It needs a QA Agent and a Test command. Floor settings say which is
missing.

- **What is broken.** Only changed lines of JavaScript and TypeScript code:
  not tests, types, comments, generated files or settings. Any other
  language is named as "not measured". The same commit always gets the same
  breaks.
- **Filling a gap.** QA's new test counts only when plain code sees it pass
  on the real code and fail on the break. One that does not is not
  committed as filling the gap.
- **Excusing one.** QA may say that no test could tell a break from the
  real code, with its reason. It then blocks nothing, and is listed for you.
- **Time.** 15 minutes by default, from 5 to 60. The result says how many
  breaks were not tried. The check of QA's own tests may take as long again.
- **Not measured** never fails a round. It happens when the tests already
  fail, cannot run, or time out unchanged.
- **Where.** On a throwaway copy, in the sandbox, with no GitHub token, no
  Git remote and no Floor Secret. An app whose tests need a secret is "not
  measured". Your branch is never touched.
- **On the Scorecard**, each work Agent and Model shows its mean, taken
  before QA adds any test.

## Risk Score

Once a pull request reaches `ready-to-merge`, fixed rules score the commit
about to merge. The score comes with each rule that decided it, in plain
words. A new commit is scored again, and an old score is never used.

| Score | When |
| --- | --- |
| **High** | Any one of: it changes a sensitive path, more than 800 lines, or names that more than 20 other files use; its Test Strength is below 60%; it took 5 or more rounds of review. |
| **Low** | All of: at most 200 lines; at most 5 other files use what it changes; Test Strength of at least 85%, or nothing to measure; at most 2 rounds of review; and the coder's Model has merged at least 20 issues of that Size in 90 days, at most 5% of which broke the default branch. |
| **Medium** | Anything else, including anything not measured. |

With Test Strength off, nothing can score Low. A break that QA excused
still counts as unnoticed here. Your own rounds of review do not count.

**Sensitive paths** are the Floor's own list: sign-in, payments, secrets,
migrations and deployment to begin with. They affect only the score. For
paths that only you may merge, use
[Owner-only Paths](issue-pipeline.md#the-merge-policy).

**Merging by it.** The third
[Merge Policy](issue-pipeline.md#the-merge-policy), **Merge automatically
up to a Risk Score I choose**, merges what scores **Low** (the default) or
**Medium** and below. A higher one waits for you, with the reasons on its
Notice. The score is only ever one more condition: every check and hold of
an automatic merge applies to a Low pull request too. Your own
`ai-office:auto-merge` label waives the score, and no hold.

**Before you choose it**, the setting shows how the Floor's last 30 merged
pull requests would have scored, how many each choice would have merged
with today's holds counted, and which of them broke the default branch.
Looking changes nothing.

## Regression Budgets

A pull request can pass every test and still make the app larger, slower or
harder to use. With this on, AI Office measures it before QA reports,
against the commit of the default branch it was made from.

It needs a QA Agent. Page checks also need the **Start command** and
**Port** that [Previews](issue-pipeline.md#previews) use. The bundle needs
a build command and the folder it writes.

| Budget | Fails the round of QA when |
| --- | --- |
| **Bundle size** | the JavaScript, CSS and WebAssembly, gzipped, grow by more than both 5% and 10 kB. Both limits can be changed. |
| **Accessibility** | a page has a serious or critical violation that the default branch's does not, by axe-core. |
| **Page speed** | never at first: it warns. Once 20 pull requests were measured you may turn on **A slower page goes back to the coder too**. |

- **Pages** are up to 10 paths of the app, `/` by default.
- **The browser reaches the app and nothing else.** What another site
  serves cannot change the result, and its files are not counted.
- **What could not be measured** says why, and never fails a round. The
  copies hold no Floor Secrets, so an app that needs one to start is not
  measured.
- Each side's setup and build may take 15 minutes, and its pages 15 more.

## Flaky tests

A test that both fails and passes on the same commit says nothing about the
commit. AI Office finds these in the reports your GitHub Actions runs
upload, and asks you about each.

**Setting it up:**

1. **Name the test checks** in Floor settings, under **Flaky tests**, as
   GitHub shows them. With none named, no report is read.
2. **Upload a report** from each of those jobs, even when the tests fail:
   JUnit XML, or the JSON of Vitest, Jest or Playwright.

   ```yaml
   - run: pnpm vitest run --reporter=default --reporter=junit --outputFile=report.xml
   - uses: actions/upload-artifact@v4
     if: always()
     with:
       name: test-report-${{ github.run_attempt }}
       path: report.xml
   ```

3. **Give the GitHub App Actions: Read and write**, as
   [Deployments](deployments.md) does. Without it, the card says that the
   reports may not be read.

Do not put `continue-on-error` on the test step: AI Office needs to see
which step failed. A report may be up to 20 MB.

**What happens then:**

- A test that failed and then passed, with every failed job run again, on 2
  commits in 14 days is proposed to you by a Notice, with links to the
  runs. Up to 10 Notices wait at a time. The rest are in Floor settings.
- **Until you approve, it blocks as any other.** Only you can put a test in
  Quarantine: no Agent, label, comment or report can.
- **Quarantine it** files an issue to fix the test, and from then on a
  failure of only quarantined tests does not block an automatic merge or
  count as a broken default branch. Another failure in the same check
  blocks. The Notice of the merge names what was ignored.
- **It ends** after 14 days, when its issue is closed, or when you end it.

**Your repository does not change.** The test still runs, and GitHub still
shows the check as failed. If branch protection requires that check, GitHub
refuses the merge, and the pull request comes to you.

The issue waits for you to hand it over with `ai-office`, as any other.

## Exploratory QA

QA checks what the issue asked for. With this on, once QA passes a pull
request, the QA Agent uses its app as a careless or hostile person would:
odd input, double clicks, going back halfway.

It needs a QA Agent and the **Start command** and **Port** that Previews
use. It does not need a preview domain.

- **It never holds a pull request up.** The pull request moves on, and
  findings wait for you. One app is explored at a time in the whole Office,
  once for each commit QA passes.
- **What counts** is what plain code can see: an uncaught error in the
  page, a server error (500 to 599), a crash, a page or app that stops
  answering, or a blank page. AI Office repeats the steps twice, each time
  in a new browser session, and reports only what broke both times.
- **What the Agent may do.** Open a path of the app, click, double-click,
  type, press a key, go back or reload. AI Office performs each step. The
  Agent runs no command, and what a page says is only ever data to it.
- **It reaches only that app.** The app runs in a container of its own, as
  a [Preview](issue-pipeline.md#previews) does, with only the Floor Secrets
  ticked for **Preview**. The browser refuses every other address, so a page
  that needs a script from elsewhere may look broken.
- **Limits.** 15 minutes, from 5 to 60, once the app answers, and 200,000
  tokens. It stops at the first of them, keeping what it found. The tokens
  count toward the Agent's Token Caps, and it stops when one pauses its
  Agent.

A Notice says how many findings wait. The pull request's page lists each
with its steps and a screenshot of each step. **File an issue** makes it an
issue, which waits for you to hand it over. **Dismiss** closes it.
Screenshots are kept until you decide, and then for 30 days, set in the
[Retention](running.md#retention) card.
