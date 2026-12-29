import type { Locator } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import { expect, signIn, test } from "../support/office.ts";
import { expectChosen, openOptions } from "../support/select.ts";

// The app's own dropdowns (components/ui/select.tsx), where only a real
// browser can say: their colours, their place over the page and inside a
// modal dialog, and the keyboard.

/** How light a colour of the element is, 0 to 1. */
const lightness = (element: Locator, property: "color" | "background-color") =>
  element.evaluate((node, name) => {
    const colour = getComputedStyle(node).getPropertyValue(name);
    return Number(/okl(?:ch|ab)\(([\d.]+)/.exec(colour)?.[1] ?? Number.NaN);
  }, property);

for (const colorScheme of ["light", "dark"] as const) {
  test(`a dropdown's open list is in ${colorScheme} mode's colours, within the window, and accessible`, async ({
    office,
    page,
  }) => {
    await office.setUp();
    await page.emulateMedia({ colorScheme });
    await signIn(page);
    await page.getByRole("link", { name: "API Key Management" }).click();
    const zone = page
      .getByRole("form", { name: "Owner's password settings" })
      .getByLabel("Time zone");
    const options = await openOptions(zone);
    const list = page.getByRole("listbox");
    const [text, background] = [
      await lightness(list, "color"),
      await lightness(list, "background-color"),
    ];
    if (colorScheme === "dark") {
      expect(text).toBeGreaterThan(0.9);
      expect(background).toBeLessThan(0.3);
    } else {
      expect(text).toBeLessThan(0.3);
      expect(background).toBeGreaterThan(0.9);
    }
    await expect(list).toBeInViewport({ ratio: 1 });
    // The one chosen is in sight, however long the list.
    await expect(
      options.and(page.locator("[aria-selected=true]")),
    ).toBeInViewport();
    await expectAccessible(page, `an open dropdown (${colorScheme})`);
  });
}

test("a dropdown in a modal dialog opens over it, and Escape closes only the list", async ({
  office,
  page,
}) => {
  await office.setUp();
  await signIn(page);
  // Short, so the dialog would clip a list drawn inside it.
  await page.setViewportSize({ width: 900, height: 420 });
  await page.getByRole("button", { name: "Search the Office" }).click();
  const dialog = page.getByRole("dialog");
  const kind = dialog.getByRole("combobox", { name: "Kind" });
  await openOptions(kind);
  const list = page.getByRole("listbox", { name: "Kind" });
  await expect(list).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(dialog).toBeVisible();
  // Chosen by the keyboard alone.
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(kind).not.toHaveAttribute("value", "");
  await page.keyboard.press("Space");
  await page.keyboard.press("Home");
  await page.keyboard.press("Tab");
  await expectChosen(kind, "");
  await expect(kind).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
