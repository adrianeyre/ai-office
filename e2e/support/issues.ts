import { agentListSchema } from "@ai-office/shared";
import type { Page } from "@playwright/test";

import {
  expect,
  signIn,
  startWithoutAiAccounts,
  type Office,
} from "./office.ts";

// Two Floors with Agents at work on their issues, for the Issues page's
// end-to-end tests and its screenshots.

const webShop = "adrianeyre/web-shop";
const blog = "adrianeyre/blog";
const criteria = "## Acceptance criteria\n\n- [ ] It works";

interface Named {
  readonly id: string;
  readonly name: string;
}

/** Sends a change as the signed-in Owner. */
export async function send(
  office: Office,
  page: Page,
  method: "POST" | "PATCH",
  path: string,
  data: object,
): Promise<void> {
  const { csrfToken } = (await (
    await page.request.get("/api/session")
  ).json()) as { csrfToken: string };
  const answer = await page.request.fetch(path, {
    method,
    data,
    headers: { "x-csrf-token": csrfToken, origin: office.baseURL },
  });
  expect(answer.status(), await answer.text()).toBeLessThan(300);
}

/**
 * Two Floors: web-shop with three coders and five issues, one of them a
 * stranger's, and blog with one. The first coder works on web-shop's #1,
 * then blog's works on its own. Resolves with web-shop's coders.
 */
export async function putToWork(
  office: Office,
  page: Page,
): Promise<readonly [Named, Named, Named]> {
  office.github.installRepository(webShop);
  office.github.installRepository(blog);
  await office.setUp();
  await office.holdSandboxes();
  await signIn(page);
  await startWithoutAiAccounts(page, office);
  await page.goto("/floor-settings");
  const repositories = page.getByRole("list", {
    name: "Repositories the App is installed on",
  });
  for (const repository of [webShop, blog]) {
    await repositories
      .getByRole("button", { name: `Add ${repository} as a Floor` })
      .click();
    await expect(
      repositories.getByRole("listitem").filter({ hasText: repository }),
    ).toContainText("Already a Floor");
  }
  // The coder there from the start is the only one to take the first issue.
  office.github.createIssue(webShop, {
    title: "Tidy the footer",
    body: criteria,
    labels: ["ai-office"],
  });
  expect(await office.pollIntake()).toBe(1);
  await expect
    .poll(async () => (await office.sandboxTasks()).length, {
      timeout: 20_000,
    })
    .toBe(1);
  office.github.createIssue(blog, {
    title: "Write a post",
    body: criteria,
    labels: ["ai-office"],
  });
  expect(await office.pollIntake()).toBe(1);
  await expect
    .poll(async () => (await office.sandboxTasks()).length, {
      timeout: 20_000,
    })
    .toBe(2);
  for (const title of ["Add a basket", "Total the basket", "Add a wish list"]) {
    office.github.createIssue(webShop, { title, body: criteria });
  }
  office.github.createIssue(webShop, {
    title: "<b>Buy</b> my basket",
    body: '<img src="https://evil.example/x.png">',
    author: "stranger",
  });
  for (let more = 0; more < 2; more += 1) {
    await send(office, page, "POST", "/api/floors/web-shop/agents", {
      role: "coder",
    });
  }
  const { agents } = agentListSchema.parse(
    await (await page.request.get("/api/floors/web-shop/agents")).json(),
  );
  const [first] = await office.sandboxTasks();
  const ada = agents.find(({ id }) => id === first?.agentId);
  const [ben, cyd] = agents.filter(
    ({ id, role }) => role === "coder" && id !== ada?.id,
  );
  if (ada === undefined || ben === undefined || cyd === undefined) {
    throw new Error("The Floor has too few coders.");
  }
  await send(office, page, "POST", "/api/issues/refresh", {});
  return [ada, ben, cyd];
}
