import {
  createFakeSentry,
  createFakeUnleash,
} from "@ai-office/orchestrator/testing";
import { devices, type Page } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import { expect, signIn, test, type Office } from "../support/office.ts";
import { chooseOption } from "../support/select.ts";

// What happens after a merge (Deployments PRD, §5; Production Watch PRD, §5;
// Staged Rollouts PRD, §5), in a real browser against the built app, the
// real server, Postgres, a fake GitHub, a fake Sentry and a fake Unleash:
// the Owner chooses a workflow, approves production and rolls a failure
// back; an error in production becomes an issue; and a flag changes when
// the Owner chooses it. Each page is checked for accessibility, in light
// and dark, and on a phone.

const shop = "adrianeyre/web-shop";
const workflow = `name: Deploy
run-name: Deploy \${{ inputs.environment }} \${{ inputs.deployment_id }}
on:
  workflow_dispatch:
    inputs:
      commit:
        required: true
      environment:
        required: true
      deployment_id:
        required: true
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: \${{ inputs.environment }}
    steps:
      - uses: actions/checkout@v5
        with:
          ref: \${{ inputs.commit }}
`;

const phone = devices["Pixel 7"].viewport;

/** Accessible in light, dark and on a phone, where nothing overflows. */
async function check(page: Page, what: string): Promise<void> {
  const before = page.viewportSize();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectAccessible(page, `${what} (${colorScheme})`);
  }
  await page.setViewportSize(phone);
  await expectAccessible(page, `${what} (phone)`);
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    ),
  ).toBe(false);
  await page.emulateMedia({ colorScheme: "light" });
  if (before !== null) {
    await page.setViewportSize(before);
  }
}

/** Signs in, with web-shop as a Floor, and opens its settings. */
async function openFloor(office: Office, page: Page): Promise<void> {
  office.github.installRepository(shop);
  office.github.grantPermissions(shop, { actions: "write" });
  office.github.pushCommit(shop, "main", {
    files: { ".github/workflows/deploy.yml": workflow },
  });
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "Floor Settings" }).click();
  await page.getByRole("button", { name: `Add ${shop} as a Floor` }).click();
  await page.getByRole("link", { name: "web-shop", exact: true }).click();
}

/** One pull request merges, and CI passes on what it made. */
async function land(office: Office, title: string): Promise<string> {
  const branch = title.toLowerCase().replaceAll(" ", "-");
  office.github.pushCommit(shop, branch, {
    files: { [`src/${branch}.ts`]: "export {};\n" },
  });
  const { number } = await office.github.repository(shop).createPullRequest({
    title,
    body: "",
    head: branch,
    base: "main",
  });
  office.github.mergePullRequest(shop, number);
  office.github.finishCI(shop, "main", { name: "test", conclusion: "success" });
  const head = await office.github.repository(shop).getBranch("main");
  return head?.sha ?? "";
}

test("choose a workflow, deploy to production, and roll a failure back", async ({
  office,
  page,
}) => {
  // AI Office looks at a run every few seconds, and the Floor every minute.
  test.setTimeout(480_000);
  await openFloor(office, page);
  const card = page.locator("#deployments");
  await chooseOption(card.getByLabel("Workflow"), "deploy.yml");
  await card.getByLabel("Staging").fill("");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(card.getByText("Saved.")).toBeVisible();

  /** Ends the newest run, once there is one more than there were. */
  const finish = async (count: number, conclusion: string) => {
    await expect
      .poll(() => office.github.workflowRunsOn(shop).length)
      .toBe(count);
    const run = office.github.workflowRunsOn(shop).at(-1);
    office.github.moveWorkflowRun(shop, run?.id ?? 0, { conclusion });
    return run?.inputs;
  };
  const slow = { timeout: 90_000 };

  const first = await land(office, "Add a basket");
  const deploy = (sha: string) =>
    card.getByRole("button", { name: `Deploy ${sha.slice(0, 7)}` });
  await expect(deploy(first)).toBeEnabled(slow);
  await check(page, "a commit ready for production");
  await deploy(first).click();
  expect(await finish(1, "success")).toMatchObject({
    commit: first,
    environment: "production",
  });
  await expect(card.getByText(`${first.slice(0, 7)} is live`)).toBeVisible(
    slow,
  );

  const second = await land(office, "Add a wish list");
  await expect(deploy(second)).toBeEnabled(slow);
  await deploy(second).click();
  await finish(2, "failure");
  const back = card.getByRole("button", {
    name: `Roll back to ${first.slice(0, 7)}`,
  });
  await expect(back).toBeEnabled(slow);
  await expect(
    card.getByText("Database changes are not undone."),
  ).toBeVisible();
  await check(page, "a failed Deployment");
  await back.click();
  expect(await finish(3, "success")).toMatchObject({ commit: first });
  await expect(
    card.getByText(`Production was rolled back to ${first.slice(0, 7)}`),
  ).toBeVisible(slow);
  await card.getByRole("button", { name: "I have seen it" }).click();
  await expect(
    card.getByRole("button", { name: "I have seen it" }),
  ).toHaveCount(0);
});

test("an error in production becomes an issue that waits, and a flag changes when the Owner chooses", async ({
  office,
  page,
}) => {
  test.setTimeout(120_000);
  const sentry = createFakeSentry();
  const unleash = createFakeUnleash();
  const [sentryAt, unleashAt] = await Promise.all([
    sentry.listen(),
    unleash.listen(),
  ]);
  try {
    await openFloor(office, page);
    const watch = page.locator("#production-watch");
    await watch.getByLabel("Organisation").fill(sentry.organization);
    await watch.getByLabel("Project").fill(sentry.project);
    await watch.getByLabel("Sentry's address").fill(sentryAt);
    await watch.getByRole("button", { name: "Save", exact: true }).click();
    await watch.getByLabel("Token").fill(sentry.token);
    await watch.getByRole("button", { name: "Save token" }).click();
    await watch.getByRole("button", { name: "Test" }).click();
    await expect(watch.getByText("Sentry's errors can be read.")).toBeVisible();
    await expect(watch.getByText(/Read every five minutes/)).toBeVisible();

    sentry.add({ type: "TypeError", count: 7 });
    // Saved again, it is read at once.
    await watch.getByLabel("Issues a day, at most").fill("6");
    await watch.getByRole("button", { name: "Save", exact: true }).click();
    const errors = watch.getByRole("list", { name: "Errors filed" });
    await expect(errors.getByText("7 occurrences")).toBeVisible();
    const [issue] = await office.github
      .repository(shop)
      .listIssues({ labels: ["production-error"] });
    expect(issue?.labels).toEqual(["production-error"]);

    const flags = page.locator("#staged-rollouts");
    await flags.getByLabel("Unleash's address").fill(unleashAt);
    await flags.getByRole("button", { name: "Save", exact: true }).click();
    await flags.getByLabel("Token").fill(unleash.token);
    await flags.getByRole("button", { name: "Save token" }).click();
    await flags.getByLabel("Flag").fill("new-checkout");
    await flags.getByLabel("Issue (optional)").fill("40");
    await flags.getByRole("button", { name: "Start", exact: true }).click();
    const widen = flags.getByRole("button", { name: "Turn on for 5%" });
    await expect(widen).toBeEnabled();
    expect(unleash.percent("new-checkout")).toBe(0);
    await widen.click();
    await expect(flags.getByText("5% of people")).toBeVisible();
    expect(unleash.percent("new-checkout")).toBe(5);

    await expect(
      page.locator("#outcome-checks").getByText(/No Spec on this Floor/),
    ).toBeVisible();
    await check(page, "Production Watch, Staged Rollouts and Outcome Checks");
    for (const secret of [sentry.token, unleash.token]) {
      expect(office.log()).not.toContain(secret);
      expect(await page.content()).not.toContain(secret);
    }
  } finally {
    await Promise.all([sentry.close(), unleash.close()]);
  }
});
