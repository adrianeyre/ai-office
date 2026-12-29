import type { Locator } from "@playwright/test";

import { expect, signIn, test } from "../support/office.ts";

// The list item under the pointer, or holding the keyboard's focus, lights
// up as a whole (ITEMS in apps/web/src/styles.css).

/** Whether the item is lit, once its light has faded in or out. */
const lit = (item: Locator, pseudo?: "::before") =>
  expect.poll(() =>
    item.evaluate((element, on) => {
      const light = getComputedStyle(element, on).getPropertyValue(
        "--item-light",
      );
      // Colours that are wholly transparent end in an alpha of 0.
      return !/(,|\/) ?0\)$/.test(light) && light !== "transparent";
    }, pseudo),
  );

test("a list's item and a table's row light up under the pointer, and with the focus", async ({
  office,
  page,
}) => {
  await office.setUp();
  await signIn(page);
  await page.getByRole("link", { name: "Floor Settings" }).click();
  const connection = page
    .getByRole("list", { name: "GitHub connections" })
    .getByRole("listitem")
    .first();
  await expect(connection).toBeVisible();
  await lit(connection, "::before").toBe(false);
  const before = await connection.boundingBox();
  await connection.hover();
  await lit(connection, "::before").toBe(true);
  expect(await connection.boundingBox()).toEqual(before);
  await page.mouse.move(0, 0);
  await lit(connection, "::before").toBe(false);
  // The keyboard's way there: from the button before it.
  await connection.getByRole("button").first().focus();
  await page.keyboard.press("Tab");
  await lit(connection, "::before").toBe(true);

  await page.goto("/general-settings/roles");
  const [first, second] = [1, 2].map((index) =>
    page.getByRole("table", { name: "Roles" }).getByRole("row").nth(index),
  ) as [Locator, Locator];
  await first.hover({ position: { x: 5, y: 5 } });
  await lit(first).toBe(true);
  await lit(second).toBe(false);
});
