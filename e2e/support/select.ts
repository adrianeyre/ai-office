import { expect, type Locator } from "@playwright/test";

// Drives the app's dropdowns (components/ui/select.tsx in apps/web), which
// Playwright's `selectOption` and `toHaveValue`, for native ones, cannot.

/** Opens the dropdown `select`, and gives its options once they are drawn. */
export async function openOptions(select: Locator): Promise<Locator> {
  await select.click();
  const list = select.locator("xpath=following-sibling::*[@role='listbox']");
  await expect(list).toBeVisible();
  return list.getByRole("option");
}

/**
 * Chooses the option with that value or text, or the one at that index,
 * waiting for it while the page is still reading what there is to choose.
 */
export async function chooseOption(
  select: Locator,
  wanted: string | { readonly index: number },
): Promise<void> {
  const options = await openOptions(select);
  let index = -1;
  await expect
    .poll(
      async () => {
        index = await options.evaluateAll(
          (all, sought) =>
            typeof sought === "string"
              ? all.findIndex(
                  (option) =>
                    option.getAttribute("data-value") === sought ||
                    option.textContent.trim() === sought,
                )
              : sought.index < all.length
                ? sought.index
                : -1,
          wanted,
        );
        return index;
      },
      `the option ${JSON.stringify(wanted)}`,
    )
    .not.toBe(-1);
  await options.nth(index).click();
}

/** Expects the dropdown `select` to have that value chosen. */
export async function expectChosen(
  select: Locator,
  value: string,
): Promise<void> {
  await expect(select).toHaveAttribute("value", value);
}
