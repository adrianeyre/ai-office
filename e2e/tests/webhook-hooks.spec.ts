import { createHmac } from "node:crypto";

import type { Page } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import { expect, signIn, test } from "../support/office.ts";
import { chooseOption } from "../support/select.ts";

// A Hook another service starts (Webhook Hooks PRD, FR-747 to FR-756), in a
// real browser against the built app, the real server and Postgres: the
// Owner adds one and gives it a secret, and a service posts to its address
// over HTTP, with no session. The card is checked for accessibility in
// light and dark, and at 360 px, where nothing overflows.

const shop = "adrianeyre/web-shop";

/** Accessible in light and dark, on a desk and at 360 px. */
async function check(page: Page, what: string): Promise<void> {
  const before = page.viewportSize();
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expectAccessible(page, `${what} (${colorScheme})`);
    await page.setViewportSize({ width: 360, height: 800 });
    await expectAccessible(page, `${what} (${colorScheme}, 360 px)`);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBe(0);
    if (before !== null) {
      await page.setViewportSize(before);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("a service's signed webhook starts a Hook, and an unsigned one does not", async ({
  office,
  page,
}) => {
  test.setTimeout(180_000);
  office.github.installRepository(shop);
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "Floor Settings" }).click();
  await page.getByRole("button", { name: `Add ${shop} as a Floor` }).click();
  await page.getByRole("link", { name: "web-shop", exact: true }).click();

  const card = page.locator("#hooks");
  await card.getByRole("button", { name: "Add a Hook" }).click();
  const form = card.getByRole("form", { name: "New Hook" });
  await form.getByLabel("Name").fill("Nightly job");
  await chooseOption(form.getByLabel("When", { exact: true }), "webhook");
  await chooseOption(form.getByLabel("Role", { exact: true }), { index: 1 });
  await chooseOption(form.getByLabel("Skill it runs"), { index: 1 });
  await form.getByRole("button", { name: "Add Hook" }).click();
  const hook = card.getByRole("listitem", { name: "Nightly job" });
  await expect(hook.getByText(/No webhook can start it yet/)).toBeVisible();
  await expect(hook.getByText(/Webhook Hooks are off/)).toBeVisible();
  await check(page, "a webhook Hook with no secret");

  // The switch, and its limit, are Paid Features' own (issue #261).
  const { csrfToken } = (await (
    await page.request.get("/api/session")
  ).json()) as { csrfToken: string };
  const turnedOn = await page.request.put(
    "/api/office/paid-features/webhook_hooks",
    {
      data: { enabled: true, limit: { unit: "tokens", tokens: 100_000 } },
      headers: { "x-csrf-token": csrfToken, origin: office.baseURL },
    },
  );
  expect(turnedOn.ok(), await turnedOn.text()).toBe(true);
  await page.reload();
  await expect(hook.getByText(/Webhook Hooks are off/)).toHaveCount(0);

  await hook.getByRole("button", { name: "Save webhook" }).press("Enter");
  await expect(hook.getByText("The webhook is saved.")).toBeVisible();
  const secret = await hook.locator("code").last().innerText();
  const address = await hook.locator("code").first().innerText();
  expect(address).toMatch(/\/api\/hooks\/[\w-]{43}$/);
  await hook.getByText("How to sign").click();
  await check(page, "a webhook Hook with its new secret");

  const body = '{"job":"nightly","result":"failed"}';
  const post = (headers: Record<string, string>) =>
    fetch(address, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  expect((await post({})).status).toBe(401);
  const right = await post({
    "x-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  });
  expect([right.status, await right.json()]).toEqual([202, { accepted: true }]);

  await page.reload();
  await expect(
    hook.getByText(/It had no x-signature-256 header/),
  ).toBeVisible();
  await expect(hook.getByText("None yet")).toHaveCount(0);
  await expect(
    hook.getByRole("list", { name: "Latest runs of Nightly job" }),
  ).toContainText("for a webhook");
  // Shown once: it is nowhere on the page now, nor in the server's log.
  await expect(page.getByText(secret)).toHaveCount(0);
  expect(office.log()).not.toContain(secret);
  expect(office.log()).not.toContain(address.split("/").at(-1));
  await check(page, "a webhook Hook that has run");
});
