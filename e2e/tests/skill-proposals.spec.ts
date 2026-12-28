import { expectAccessible } from "../support/accessibility.ts";
import { expect, signIn, test } from "../support/office.ts";

// A Skill the Manager proposed, in the Floor's Skills card (Skill Proposals
// PRD, FR-762, FR-763), in a real browser against the built app: its
// evidence, WCAG AA in light and dark, and a phone's width. The proposal is
// stood in for, since only a weekly run makes one; the orchestrator's tests
// make, open and merge one for real.

const repository = "adrianeyre/web-shop";
const proposal = {
  id: 3,
  name: "seed-database",
  description: "Seeds the test database before a test that reads orders.",
  path: ".agents/skills/seed-database/SKILL.md",
  content: `---\nname: seed-database\ndescription: Seeds the test database.\n---\n\n1. Run \`pnpm db:reset\`.\n2. ${"Then wait for it. ".repeat(12)}\n`,
  before: "---\nname: seed-database\ndescription: Seeds it.\n---\n\nRun it.\n",
  proposedAt: "2027-01-04T09:00:30.000Z",
  issues: [12, 19, 27].map((number) => ({
    number,
    url: `https://github.com/${repository}/issues/${String(number)}`,
  })),
};

for (const colorScheme of ["light", "dark"] as const) {
  test(`a proposed Skill shows its evidence, meets WCAG AA and fits a phone (${colorScheme})`, async ({
    office,
    page,
  }) => {
    office.github.installRepository(repository);
    await office.setUp();
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.route("**/api/floors/web-shop/skill-proposals", (route) =>
      route.fulfill({ json: { proposals: [proposal] } }),
    );
    await signIn(page);
    await page.getByRole("link", { name: "Floor Settings" }).click();
    await page
      .getByRole("button", { name: `Add ${repository} as a Floor` })
      .click();
    await expect(page.getByText("Already a Floor")).toBeVisible();
    // Where the Notice's link leads.
    await page.goto(
      new URL("/floor-settings/web-shop#floor-skills", page.url()).href,
    );

    const item = page
      .locator("#floor-skills")
      .getByRole("listitem", { name: "Proposed Skill seed-database" });
    await expect(item).toBeVisible();
    await expect(item.getByRole("link", { name: "#19" })).toHaveAttribute(
      "href",
      `https://github.com/${repository}/issues/19`,
    );
    await expectAccessible(
      page,
      `Floor Settings, a proposed Skill (${colorScheme})`,
    );

    await page.setViewportSize({ width: 360, height: 740 });
    await item.scrollIntoViewIfNeeded();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    for (const name of [
      "Open seed-database as pull request",
      "Reject seed-database",
    ]) {
      await expect(item.getByRole("button", { name })).toBeInViewport({
        ratio: 0,
      });
      const box = await item.getByRole("button", { name }).boundingBox();
      expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(360);
    }
  });
}
