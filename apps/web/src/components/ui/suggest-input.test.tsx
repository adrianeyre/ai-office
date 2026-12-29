import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it, vi } from "vitest";

import { optionsOf } from "../../testing/select.ts";
import { Dialog } from "./dialog.tsx";
import { SuggestInput } from "./suggest-input.tsx";

afterEach(cleanup);

function Form({ sent }: { sent: (values: { model: string }) => void }) {
  const { register, handleSubmit } = useForm({ defaultValues: { model: "" } });
  return (
    <form
      onSubmit={(event) =>
        void handleSubmit((values) => {
          sent(values);
        })(event)
      }
    >
      <SuggestInput
        aria-label="Model"
        suggestions={[
          { value: "whisper-1", note: "Speech" },
          { value: "gpt-mini" },
          { value: "gpt-large" },
        ]}
        {...register("model")}
      />
    </form>
  );
}

const model = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Model" });
const list = () => screen.queryByRole("listbox", { name: "Suggestions" });

describe("SuggestInput", () => {
  it("offers what matches as it is typed, and takes the one the arrows are on", async () => {
    const sent = vi.fn();
    const user = userEvent.setup();
    render(<Form sent={sent} />);
    await user.tab();
    expect(list()).toBeNull();
    await user.keyboard("gpt");
    expect(
      screen.getAllByRole("option").map(({ textContent }) => textContent),
    ).toEqual(["gpt-mini", "gpt-large"]);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(model().value).toBe("gpt-large");
    expect(list()).toBeNull();
    expect(sent).not.toHaveBeenCalled();
    // The form heard of it, and Enter submits again.
    await user.keyboard("{Enter}");
    expect(sent.mock.calls).toEqual([[{ model: "gpt-large" }]]);
  });

  it("welcomes a value it does not offer", async () => {
    const sent = vi.fn();
    render(<Form sent={sent} />);
    await userEvent.type(model(), "gpt-new{Enter}");
    expect(sent.mock.calls).toEqual([[{ model: "gpt-new" }]]);
  });

  it("offers everything when pressed, though one is already written", async () => {
    render(<Form sent={vi.fn()} />);
    await userEvent.click(model());
    await userEvent.click(screen.getByRole("option", { name: /whisper-1/ }));
    expect(model().value).toBe("whisper-1");
    expect(document.activeElement).toBe(model());
    expect(optionsOf(model()).map(({ value }) => value)).toEqual([
      "whisper-1",
      "gpt-mini",
      "gpt-large",
    ]);
  });

  it("closes on Escape, and only then the dialog around it", async () => {
    const onClose = vi.fn();
    render(
      <Dialog open onClose={onClose} title="Models" closeLabel="Close">
        <Form sent={vi.fn()} />
      </Dialog>,
    );
    await userEvent.click(model());
    await userEvent.keyboard("{Escape}");
    expect(list()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });
});
