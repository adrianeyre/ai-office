import { fireEvent, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

// Drives the app's dropdowns (components/ui/select.tsx) in unit tests, whose
// options are in the page only while the list is open.

/** The open list of the dropdown `select`. */
function listOf(select: HTMLElement): HTMLElement {
  const list = document.getElementById(
    select.getAttribute("aria-controls") ?? "",
  );
  if (list === null) {
    throw new Error("The dropdown did not open: is it disabled?");
  }
  return list;
}

/** Opens the dropdown `select` and presses the option with that value or text. */
export async function chooseOption(
  user: Pick<UserEvent, "click">,
  select: HTMLElement,
  wanted: string,
): Promise<void> {
  await user.click(select);
  const option = within(listOf(select))
    .getAllByRole("option")
    .find(
      (each) =>
        each.getAttribute("data-value") === wanted || textOf(each) === wanted,
    );
  if (option === undefined) {
    throw new Error(`The dropdown has no option "${wanted}".`);
  }
  if (option.getAttribute("aria-disabled") === "true") {
    throw new Error(`The option "${wanted}" is disabled.`);
  }
  await user.click(option);
}

export interface ShownOption {
  value: string;
  text: string;
  disabled: boolean;
}

/**
 * What a dropdown, or a field with suggestions, offers: it is opened to
 * look, then closed.
 */
export function optionsOf(select: HTMLElement): ShownOption[] {
  fireEvent.click(select);
  const options = within(listOf(select))
    .queryAllByRole("option")
    .map((option) => ({
      value: option.getAttribute("data-value") ?? "",
      text: textOf(option),
      disabled: option.getAttribute("aria-disabled") === "true",
    }));
  fireEvent.keyDown(select, { key: "Escape" });
  return options;
}

/** The text of the option the dropdown `select` shows as chosen. */
export function chosenText(select: HTMLElement): string {
  return textOf(select);
}

/** Without the space that keeps an empty line its height. */
function textOf(element: HTMLElement): string {
  return element.textContent.replace("\u00a0", "");
}
