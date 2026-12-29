import {
  fakeOwnerNumber,
  fakeTwilioAccount,
} from "@ai-office/communications/testing/twilio";
import { fakeBotToken } from "@ai-office/communications/testing/telegram";
import type { Page } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import { expect, signIn, test } from "../support/office.ts";
import { chooseOption } from "../support/select.ts";

// Paid Features, Telegram and texts and calls (their PRDs; #261, #262,
// #267), in a real browser against the built app, the real server and
// Postgres: each card is checked for accessibility in light and dark, and at
// 360 px, where nothing overflows. Neither Telegram nor Twilio is reached:
// what only they can bring about is a stubbed answer here, and is tried
// against fakes of both in the packages' own tests.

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

test("Paid Features start off, and need a limit and what each depends on", async ({
  office,
  page,
}) => {
  test.setTimeout(180_000);
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "General Settings" }).click();
  const list = page.getByRole("list", { name: "Paid Features" });
  await expect(list.locator("> li")).toHaveCount(6);
  await expect(
    list.getByText(/Connect Twilio first, under Connections/).first(),
  ).toBeVisible();
  await check(page, "Paid Features");

  // By keyboard alone: a limit, on, and all of them off.
  await list.getByLabel("Webhook Hooks monthly limit (tokens)").focus();
  await page.keyboard.type("50000");
  await page.keyboard.press("Tab");
  const turnOn = list.getByRole("button", { name: "Turn Webhook Hooks on" });
  await expect(turnOn).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    list.getByRole("button", { name: "Turn Webhook Hooks off" }),
  ).toBeVisible();
  await check(page, "Paid Features with one on");
  const allOff = page.getByRole("button", { name: "Turn all off" });
  await expect(allOff).toBeEnabled();
  await allOff.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Every Paid Feature is off. Their settings are kept."),
  ).toBeVisible();
  await expect(turnOn).toBeVisible();
});

test("Telegram and the Owner's phone are set up on their Connections", async ({
  office,
  page,
}) => {
  test.setTimeout(240_000);
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "General Settings" }).click();
  await page.getByRole("link", { name: "Manage Connections" }).click();
  const form = page.getByRole("form", { name: "Add a Connection" });
  await chooseOption(form.getByLabel("Type", { exact: true }), "telegram");
  await form.getByLabel("Name").fill("My bot");
  await form.locator("#connection-telegram-token").fill(fakeBotToken);
  await form.getByRole("button", { name: "Add Connection" }).click();
  await expect(
    page.getByRole("region", { name: "Your Telegram account" }),
  ).toContainText("No account is linked");

  await chooseOption(form.getByLabel("Type", { exact: true }), "twilio");
  await form.getByLabel("Name").fill("My phone");
  await form
    .locator("#connection-twilio-sid")
    .fill(fakeTwilioAccount.accountSid);
  await form
    .locator("#connection-twilio-token")
    .fill(fakeTwilioAccount.authToken);
  await form.locator("#connection-twilio-from").fill(fakeTwilioAccount.from);
  await form.getByRole("button", { name: "Add Connection" }).click();
  const phone = page.getByRole("region", { name: "Your phone" });
  await expect(phone.getByLabel("Your mobile number")).toBeVisible();
  await expect(phone.getByRole("checkbox", { checked: true })).toHaveCount(0);

  await phone.getByLabel("Phone PIN", { exact: true }).fill("123456");
  await phone.getByRole("button", { name: "Set the PIN" }).click();
  await expect(phone.getByRole("alert")).toContainText("too easy to guess");
  await phone.getByLabel("Phone PIN", { exact: true }).fill("482913");
  await phone.getByRole("button", { name: "Set the PIN" }).click();
  await expect(
    phone.getByRole("button", { name: "Change the PIN" }),
  ).toBeVisible();
  await phone.getByLabel(/Questions that hold work up/).check();
  await phone.getByLabel("Price of a text, US$").fill("0.05");
  await phone.getByLabel("Price of a minute's call, US$").fill("0.02");
  await phone.getByRole("button", { name: "Save when to ring" }).click();
  await expect(phone.getByRole("status")).toHaveText("Done.");
  await check(page, "Telegram and the phone before a number is confirmed");

  await page.reload();
  await expect(phone.getByLabel(/Questions that hold work up/)).toBeChecked();
  const content = await page.content();
  for (const secret of [
    fakeBotToken,
    fakeTwilioAccount.authToken,
    fakeTwilioAccount.from,
    "482913",
  ]) {
    expect(content).not.toContain(secret);
    expect(office.log()).not.toContain(secret);
  }

  // As it is once Twilio has texted the code: only Twilio can bring it here.
  await page.route("**/api/connections/*/phone", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...((await response.json()) as object),
        number: { hint: fakeOwnerNumber.slice(-3), confirmed: false },
        codeExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    });
  });
  await page.reload();
  await expect(phone.getByLabel("The code we texted you")).toBeVisible();
  await check(page, "a number whose code was sent");
});
