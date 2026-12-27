import type { Locator, Page } from "@playwright/test";

import { expectAccessible, settled } from "../support/accessibility.ts";
import { testAction } from "../support/control.ts";
import {
  expect,
  openConversation,
  ownerPassword,
  signIn,
  startWithoutAiAccounts,
  test,
  type Office,
} from "../support/office.ts";

// The Manager Screen (its PRD, FR-477 to FR-505) and decisions on a phone
// (FR-525 to FR-530), in a real browser against the built app, Postgres and
// a fake GitHub: work started from a guided form in each layout, the
// screen at 360 px and with a keyboard, axe in light and dark, and a
// decision opened from its link after signing in.

const views = ["Step by step", "Chat", "Side by side"] as const;
const screenUrl = "/floors/web-shop/manager";

/** A Floor whose repository has three open issues. */
async function setUp(office: Office, page: Page) {
  office.github.installRepository("adrianeyre/web-shop");
  await office.setUp();
  await signIn(page);
  await startWithoutAiAccounts(page, office);
  await page.goto("/floor-settings");
  await page
    .getByRole("button", { name: "Add adrianeyre/web-shop as a Floor" })
    .click();
  await expect(page.getByText("Already a Floor")).toBeVisible();
  for (const title of ["Add a basket", "Add a wish list", "Tidy the footer"]) {
    office.github.createIssue("adrianeyre/web-shop", {
      title,
      body: "## Acceptance criteria\n\n- [ ] It works",
    });
  }
}

/** Opens the screen, once what may be started is read. */
async function openScreen(page: Page, search = "") {
  await page.goto(`${screenUrl}${search}`);
  await expect(page.getByTestId("manager-screen")).toBeVisible();
}

const setView = async (page: Page, name: string) => {
  await page.getByText(name, { exact: true }).first().click();
  await expect(page.getByRole("radio", { name })).toBeChecked();
};

const choice = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}`) });

const raiseMerge = (office: Office, number = 14) =>
  office.raiseNotice({
    kind: "action",
    title: `PR #${String(number)} awaiting your approval`,
    floorId: "web-shop",
    actions: [testAction],
  });

/** How much wider than the screen the page is. */
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/** The targets a finger could miss, as "name: width x height". */
const smallTargets = (within: Locator) =>
  within.evaluate((root) =>
    [
      ...root.querySelectorAll<HTMLElement>(
        "button, a, summary, label:has(input), select, textarea",
      ),
    ]
      .filter((element) => {
        const { width, height } = element.getBoundingClientRect();
        // A link within a sentence is as tall as its line (WCAG 2.5.8).
        const inline = getComputedStyle(element).display === "inline";
        return width > 1 && height > 1 && height < 43.5 && !inline;
      })
      .map((element) => {
        const { width, height } = element.getBoundingClientRect();
        return `${(element.ariaLabel ?? element.textContent).slice(0, 40)}: ${width.toFixed(0)}x${height.toFixed(0)}`;
      }),
  );

for (const view of views) {
  test(`${view}: starts exactly the ticked issues, in one Batch, with no Plan to approve`, async ({
    office,
    page,
  }) => {
    test.setTimeout(90_000);
    await setUp(office, page);
    await openScreen(page);
    await setView(page, view);

    await choice(page, "Work on existing issues").click();
    const job = page.getByTestId("screen-job");
    await expect(
      job.getByRole("heading", { name: "Work on existing issues" }),
    ).toBeFocused();
    await job.getByRole("checkbox", { name: /Add a basket/ }).check();
    await job.getByRole("checkbox", { name: /Tidy the footer/ }).check();
    await job.getByRole("button", { name: "Continue" }).click();
    await expect(
      job.getByRole("heading", { name: "What will happen" }),
    ).toBeFocused();
    await expect(job).toContainText("#1 Add a basket");
    await expect(job).toContainText("#3 Tidy the footer");
    await expect(job).toContainText("Pull requestsOne");
    await job.getByRole("button", { name: "Start" }).click();
    await expect(
      page.getByText("Started. The Agents take the issues in turn."),
    ).toBeVisible();

    // Its Batch is under way, though this Floor's Plans wait for approval.
    await expect
      .poll(async () =>
        (await office.sandboxTasks()).map(({ issue }) => issue).sort(),
      )
      .toContain(1);
    expect(
      (await office.sandboxTasks()).every(({ issue }) => issue !== 2),
    ).toBe(true);
    if (view === "Side by side") {
      await expect(page.getByText("Batch 1").first()).toBeVisible();
    }
    await page.goto("/activity");
    await expect(
      page.getByText(/Batch 1.*(approved|started)/i).first(),
    ).toBeVisible();

    // The layout is this browser's until it is changed.
    await openScreen(page);
    await expect(page.getByRole("radio", { name: view })).toBeChecked();
  });
}

test("changing the view keeps the form, what is written and the place", async ({
  office,
  page,
}) => {
  await setUp(office, page);
  await openScreen(page);
  await page.getByLabel(/^Message /).fill("Half a thought");
  await choice(page, "Fix a bug").click();
  await page.getByLabel("What goes wrong?").fill("The basket is empty");
  for (const view of ["Chat", "Side by side", "Step by step"]) {
    await setView(page, view);
    await expect(page.getByLabel("What goes wrong?")).toHaveValue(
      "The basket is empty",
    );
    await expect(page.getByLabel(/^Message /)).toHaveValue("Half a thought");
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("screen-job")).toContainText(/wait|approve/i);
});

test("with a keyboard alone: a choice, its questions and Start", async ({
  office,
  page,
}) => {
  await setUp(office, page);
  await openScreen(page);
  const build = choice(page, "Fix a bug");
  await expect(build).toBeEnabled();
  await build.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Fix a bug" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("What goes wrong?")).toBeFocused();
  await page.keyboard.type("It crashes");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "What will happen" }),
  ).toBeFocused();
  // The way back, also by keyboard, with what was written.
  await page.getByRole("button", { name: "Back", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("What goes wrong?")).toHaveValue("It crashes");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`every layout is accessible (${colorScheme})`, async ({
    office,
    page,
  }) => {
    test.setTimeout(180_000);
    await setUp(office, page);
    await raiseMerge(office);
    await page.emulateMedia({ colorScheme });
    await openScreen(page);
    for (const view of views) {
      await setView(page, view);
      const named = (what: string) => `${view}, ${what} (${colorScheme})`;
      await expect(page.getByTestId("needs-you")).toBeVisible();
      await expectAccessible(page, named("the start"));
      for (const form of [
        "Build something new",
        "Work on existing issues",
        "Think an idea through",
        "Check on progress",
        "Look after the code",
        "Start a new product",
      ]) {
        await choice(page, form).click();
        await expect(page.getByTestId("screen-job")).toBeVisible();
        await expectAccessible(page, named(form));
        await page
          .getByRole("button", { name: /^(Cancel|Back to the start)$/ })
          .first()
          .click();
      }
      await page.getByRole("button", { name: "Tools" }).click();
      await expectAccessible(page, named("Tools"));
      await page.getByRole("button", { name: "Back to the start" }).click();
      await page.getByRole("button", { name: "More", exact: true }).click();
      await expectAccessible(page, named("More"));
      await page.keyboard.press("Escape");
    }
    await setView(page, "Step by step");
    await openConversation(page);
    await expectAccessible(page, `the whole conversation (${colorScheme})`);
    await page.goto("/decisions");
    await expect(page.getByRole("list", { name: "Decisions" })).toBeVisible();
    await expectAccessible(page, `Decisions (${colorScheme})`);
  });
}

test.describe("on a 360 px phone", () => {
  test.use({
    viewport: { width: 360, height: 740 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });

  test("every layout fits, with targets a finger hits and a short list of what needs the Owner", async ({
    office,
    page,
  }) => {
    test.setTimeout(180_000);
    await setUp(office, page);
    for (const number of [14, 15, 16, 17]) {
      await raiseMerge(office, number);
    }
    await openScreen(page);
    const screen = page.getByTestId("manager-screen");
    const fits = async (what: string) => {
      await settled(page);
      expect.soft(await overflow(page), `${what} scrolls sideways`).toBe(0);
      expect.soft(await smallTargets(screen), what).toEqual([]);
    };
    for (const view of views) {
      await setView(page, view);
      const strip = page.getByTestId("needs-you");
      await expect(strip.getByRole("listitem")).toHaveCount(3);
      await expect(
        strip.getByRole("button", { name: "Show all 4" }),
      ).toBeVisible();
      const box = await strip.boundingBox();
      expect
        .soft(box?.height ?? 999, `${view}: the list's height`)
        .toBeLessThanOrEqual(740 / 3);
      await fits(`${view}, the start`);
      for (const form of [
        "Build something new",
        "Work on existing issues",
        "Think an idea through",
        "Check on progress",
        "Start a new product",
      ]) {
        if (view === "Side by side") {
          await page.getByRole("tab", { name: /^Start/ }).tap();
        }
        await choice(page, form).tap();
        await expect(page.getByTestId("screen-job")).toBeVisible();
        await fits(`${view}, ${form}`);
        await page
          .getByRole("button", { name: /^(Cancel|Back to the start)$/ })
          .first()
          .tap();
      }
      await page.getByRole("button", { name: "Tools" }).tap();
      await fits(`${view}, Tools`);
      await page.getByRole("button", { name: "Back to the start" }).tap();
    }
  });

  test("a decision's link opens it after signing in, and it is decided there", async ({
    office,
    page,
  }) => {
    await setUp(office, page);
    const id = await raiseMerge(office);
    await page.context().clearCookies();
    await page.goto(`${screenUrl}?decision=notice:${id}`);
    await expect(page).toHaveURL(/\/login\?next=/);
    await page.getByLabel("Password").fill(ownerPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).tap();
    const job = page.getByTestId("screen-job");
    await expect(job).toContainText("PR #14 awaiting your approval");
    expect(await overflow(page)).toBe(0);
    expect(await smallTargets(job)).toEqual([]);
    await job.getByRole("button", { name: testAction.label }).tap();
    await expect(page.getByText("Done.", { exact: true })).toBeVisible();
    await expect(page.getByTestId("needs-you")).toHaveCount(0);

    // The same link again says that it is decided.
    await page.goto(`${screenUrl}?decision=notice:${id}`);
    await expect(
      page.getByRole("heading", { name: "Nothing waits here now" }),
    ).toBeVisible();
  });

  test("one question at a time, with its place and Back", async ({
    office,
    page,
  }) => {
    await setUp(office, page);
    await openScreen(page);
    await choice(page, "Work on existing issues").tap();
    await expect(page.getByText("Question 1 of 2")).toBeVisible();
    await page.getByRole("checkbox", { name: /Add a wish list/ }).check();
    await page.getByRole("button", { name: "Next" }).tap();
    await expect(page.getByText("Question 2 of 2")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "How should it come back to you?" }),
    ).toBeFocused();
    await page.getByRole("button", { name: "Back", exact: true }).tap();
    await expect(
      page.getByRole("checkbox", { name: /Add a wish list/ }),
    ).toBeChecked();
  });
});
