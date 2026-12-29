import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import { chooseOption, chosenText, optionsOf } from "../../testing/select.ts";
import { Dialog } from "./dialog.tsx";
import { Label } from "./label.tsx";
import { Select, type SelectProps } from "./select.tsx";

afterEach(cleanup);

/** A Select whose parent keeps its value, telling `chosen` of each change. */
function Fruit({
  chosen = () => undefined,
  start = "",
  ...props
}: {
  chosen?: (value: string) => void;
  start?: string;
} & SelectProps) {
  const [value, setValue] = useState(start);
  return (
    <>
      <Label htmlFor="fruit">Fruit</Label>
      <Select
        id="fruit"
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          chosen(event.target.value);
        }}
        {...props}
      >
        <option value="">Any fruit</option>
        <option value="apple">Apple</option>
        <option value="apricot">Apricot</option>
        <option value="fig" disabled>
          Fig
        </option>
        <optgroup label="Citrus">
          <option value="lemon">Lemon</option>
          <option value="blood orange">Blood orange</option>
        </optgroup>
      </Select>
    </>
  );
}

const fruit = () =>
  screen.getByRole<HTMLButtonElement>("combobox", { name: "Fruit" });
const list = () => screen.queryByRole("listbox");
/** The text of the option the keyboard is on. */
const active = () =>
  document.getElementById(fruit().getAttribute("aria-activedescendant") ?? "")
    ?.textContent;

describe("Select", () => {
  it("is a combobox named by its label, showing the option chosen, its list closed", () => {
    render(<Fruit start="apple" />);
    expect(chosenText(fruit())).toBe("Apple");
    expect(fruit().value).toBe("apple");
    expect(fruit().getAttribute("aria-expanded")).toBe("false");
    expect(fruit().getAttribute("aria-haspopup")).toBe("listbox");
    expect(list()).toBeNull();
  });

  it("lists every option, disabled ones and groups included, and marks the one chosen", async () => {
    render(<Fruit start="apple" />);
    await userEvent.click(fruit());
    const open = screen.getByRole("listbox", { name: "Fruit" });
    expect(fruit().getAttribute("aria-controls")).toBe(open.id);
    expect(fruit().getAttribute("aria-expanded")).toBe("true");
    const marked = within(open).getByRole("option", { selected: true });
    expect(marked.textContent).toBe("Apple");
    const citrus = within(open).getByRole("group", { name: "Citrus" });
    expect(
      within(citrus)
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual(["Lemon", "Blood orange"]);
    await userEvent.click(fruit());
    expect(optionsOf(fruit())).toEqual([
      { value: "", text: "Any fruit", disabled: false },
      { value: "apple", text: "Apple", disabled: false },
      { value: "apricot", text: "Apricot", disabled: false },
      { value: "fig", text: "Fig", disabled: true },
      { value: "lemon", text: "Lemon", disabled: false },
      { value: "blood orange", text: "Blood orange", disabled: false },
    ]);
    expect(list()).toBeNull();
  });

  it("chooses the option pressed, the empty value too, and says nothing of the one already chosen", async () => {
    const chosen = vi.fn();
    render(<Fruit chosen={chosen} />);
    await chooseOption(userEvent, fruit(), "Lemon");
    expect(chosenText(fruit())).toBe("Lemon");
    expect(document.activeElement).toBe(fruit());
    await chooseOption(userEvent, fruit(), "lemon");
    await chooseOption(userEvent, fruit(), "");
    expect(chosenText(fruit())).toBe("Any fruit");
    expect(chosen.mock.calls).toEqual([["lemon"], [""]]);
  });

  it("does not choose a disabled option", async () => {
    const chosen = vi.fn();
    render(<Fruit chosen={chosen} />);
    await userEvent.click(fruit());
    await userEvent.click(screen.getByRole("option", { name: "Fig" }));
    expect(chosen).not.toHaveBeenCalled();
    expect(list()).not.toBeNull();
  });

  it("is worked by the arrows, Home and End, over disabled options", async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Fruit chosen={chosen} start="apricot" />);
    await user.tab();
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe("Apricot");
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe("Lemon");
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(active()).toBe("Apple");
    await user.keyboard("{End}");
    expect(active()).toBe("Blood orange");
    await user.keyboard("{ArrowDown}");
    expect(active()).toBe("Blood orange");
    await user.keyboard("{Home}{ArrowUp}");
    expect(active()).toBe("Any fruit");
    await user.keyboard("{PageDown}");
    expect(active()).toBe("Blood orange");
    await user.keyboard("{PageUp}");
    expect(active()).toBe("Any fruit");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(list()).toBeNull();
    expect(chosen.mock.calls).toEqual([["apple"]]);
    // Space opens it and chooses too.
    await user.keyboard(" {ArrowDown} ");
    expect(list()).toBeNull();
    expect(chosen.mock.lastCall).toEqual(["apricot"]);
  });

  it("goes to what is typed, spaces included, and round what one letter starts", async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(<Fruit chosen={chosen} />);
    await user.tab();
    await user.keyboard("blood o");
    expect(active()).toBe("Blood orange");
    await user.keyboard("{Enter}");
    expect(chosen.mock.lastCall).toEqual(["blood orange"]);
    await user.keyboard("a");
    expect(active()).toBe("Any fruit");
    await user.keyboard("a");
    expect(active()).toBe("Apple");
    await user.keyboard("a");
    expect(active()).toBe("Apricot");
  });

  it("chooses on Tab and goes on to the next field", async () => {
    const chosen = vi.fn();
    const user = userEvent.setup();
    render(
      <>
        <Fruit chosen={chosen} />
        <button>Next</button>
      </>,
    );
    await user.tab();
    await user.keyboard("{ArrowDown}{ArrowDown}{Tab}");
    expect(chosen.mock.calls).toEqual([["apple"]]);
    expect(list()).toBeNull();
    expect(document.activeElement?.textContent).toBe("Next");
  });

  it("closes on Escape, and only then the dialog around it", async () => {
    const chosen = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <Dialog open onClose={onClose} title="Basket" closeLabel="Close basket">
        <Fruit chosen={chosen} />
      </Dialog>,
    );
    await user.click(fruit());
    // Inside the dialog: all outside a modal one is inert.
    expect(list()?.closest("dialog")).not.toBeNull();
    await user.keyboard("{ArrowDown}{Escape}");
    expect(list()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(chosen).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes when anything else is pressed or focused", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Fruit />
        <p>Elsewhere</p>
      </>,
    );
    await user.click(fruit());
    fireEvent.pointerDown(screen.getByText("Elsewhere"));
    expect(list()).toBeNull();
    await user.click(fruit());
    act(() => {
      fruit().blur();
    });
    expect(list()).toBeNull();
  });

  it("does not open while disabled, by itself or by its fieldset", async () => {
    const { unmount } = render(<Fruit disabled />);
    expect(fruit().disabled).toBe(true);
    await userEvent.click(fruit());
    expect(list()).toBeNull();
    unmount();
    render(
      <fieldset disabled>
        <Fruit />
      </fieldset>,
    );
    fireEvent.keyDown(fruit(), { key: "ArrowDown" });
    expect(list()).toBeNull();
  });

  it("starts on its first option when nobody says otherwise, and keeps its own value", async () => {
    render(
      <Select aria-label="Size">
        <option value="s" disabled>
          Small
        </option>
        <option value="m">Medium</option>
        <option value="l">Large</option>
      </Select>,
    );
    const size = screen.getByRole<HTMLButtonElement>("combobox", {
      name: "Size",
    });
    expect(size.value).toBe("m");
    await chooseOption(userEvent, size, "Large");
    expect(size.value).toBe("l");
  });

  it("takes part in its form: its value is sent, and one that is required must be chosen", async () => {
    const sent = vi.fn();
    render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
          sent(new FormData(event.currentTarget).get("fruit"));
        }}
      >
        <Fruit name="fruit" required aria-describedby="hint" />
        <p id="hint">One of ours</p>
        <button>Send</button>
      </form>,
    );
    expect(fruit().getAttribute("aria-required")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(sent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(fruit());
    expect(fruit().getAttribute("aria-invalid")).toBe("true");
    const problem = screen.getByText("Choose an option.");
    expect(fruit().getAttribute("aria-describedby")).toBe(`hint ${problem.id}`);
    await chooseOption(userEvent, fruit(), "Lemon");
    expect(screen.queryByText("Choose an option.")).toBeNull();
    expect(fruit().getAttribute("aria-invalid")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(sent.mock.calls).toEqual([["lemon"]]);
  });

  it("works with react-hook-form's register: its default, setValue, reset, blur and focus", async () => {
    const sent = vi.fn();
    function Form() {
      const { register, handleSubmit, setValue, setFocus, reset, formState } =
        useForm({ defaultValues: { size: "l" } });
      return (
        <form
          onSubmit={(event) =>
            void handleSubmit((values) => {
              sent(values);
            })(event)
          }
        >
          <Select aria-label="Size" {...register("size")}>
            <option value="">Any size</option>
            <option value="m">Medium</option>
            <option value="l">Large</option>
          </Select>
          <p>
            {formState.isDirty ? "Changed" : "As it was"},{" "}
            {formState.touchedFields.size === true ? "touched" : "untouched"}
          </p>
          <button
            type="button"
            onClick={() => {
              setValue("size", "", { shouldDirty: true });
            }}
          >
            Clear
          </button>
          <button
            type="button"
            onClick={() => {
              reset();
            }}
          >
            Reset
          </button>
          <button
            type="button"
            onClick={() => {
              setFocus("size");
            }}
          >
            Focus
          </button>
          <button>Send</button>
        </form>
      );
    }
    render(<Form />);
    const size = screen.getByRole<HTMLButtonElement>("combobox", {
      name: "Size",
    });
    const press = (name: string) =>
      userEvent.click(screen.getByRole("button", { name }));
    expect(chosenText(size)).toBe("Large");
    expect(screen.getByText("As it was, untouched")).toBeDefined();
    await chooseOption(userEvent, size, "Medium");
    await userEvent.tab();
    expect(screen.getByText("Changed, touched")).toBeDefined();
    await press("Send");
    expect(sent.mock.lastCall).toEqual([{ size: "m" }]);
    await press("Clear");
    expect(chosenText(size)).toBe("Any size");
    await press("Send");
    expect(sent.mock.lastCall).toEqual([{ size: "" }]);
    await press("Reset");
    expect(chosenText(size)).toBe("Large");
    await press("Focus");
    expect(document.activeElement).toBe(size);
  });
});
