import { useId, useRef, useState, type ComponentProps } from "react";

import { Input } from "./input.tsx";
import { Listbox, optionId } from "./listbox.tsx";

/** What a SuggestInput offers: a value, and perhaps a word about it. */
export interface Suggestion {
  value: string;
  note?: string | undefined;
}

/**
 * An `Input` that offers values as you type, any other being as welcome: a
 * `<datalist>` in the app's own style. Typing, a click or the down arrow
 * opens the list, Enter takes the suggestion the arrows are on, and Escape
 * closes the list alone.
 */
export function SuggestInput({
  suggestions,
  onKeyDown,
  onBlur,
  onInput,
  onClick,
  ...props
}: Omit<ComponentProps<"input">, "list" | "role" | "type"> & {
  suggestions: readonly Suggestion[];
}) {
  const listId = useId();
  const field = useRef<HTMLDivElement>(null);
  // The text its list narrows to, while it is open: "" for all of them.
  const [sought, setSought] = useState<string>();
  const [active, setActive] = useState<number>();

  const choices =
    sought === undefined
      ? []
      : suggestions
          .filter(({ value, note = "" }) =>
            `${value} ${note}`.toLowerCase().includes(sought.toLowerCase()),
          )
          .map(({ value, note }) => ({
            value,
            text: value,
            note,
            disabled: false,
          }));
  const open = choices.length > 0;
  const show = (text: string | undefined) => {
    setSought(text);
    setActive(undefined);
  };
  /** Everything, unless what is written so far narrows it. */
  const showFor = (text: string) => {
    show(suggestions.some(({ value }) => value === text) ? "" : text);
  };

  const choose = (index: number) => {
    const input = field.current?.querySelector("input");
    const choice = choices[index];
    if (input == null || choice === undefined) {
      return;
    }
    // As if typed, so whoever keeps the value hears of it: React watches
    // the element's own setter, and only the prototype's gets past it.
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, choice.value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    show(undefined);
  };

  return (
    <div ref={field} data-slot="suggest-input" className="relative w-full">
      <Input
        autoComplete="off"
        {...props}
        role="combobox"
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && active !== undefined ? optionId(listId, active) : undefined
        }
        onInput={(event) => {
          onInput?.(event);
          show(event.currentTarget.value);
        }}
        onClick={(event) => {
          onClick?.(event);
          if (!open && !event.currentTarget.readOnly) {
            showFor(event.currentTarget.value);
          }
        }}
        onBlur={(event) => {
          onBlur?.(event);
          show(undefined);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          const { key } = event;
          if (event.defaultPrevented || event.nativeEvent.isComposing) {
            return;
          }
          const down = key === "ArrowDown";
          if (!open) {
            if (!down || event.currentTarget.readOnly) {
              return;
            }
            showFor(event.currentTarget.value);
          } else if (down || key === "ArrowUp") {
            // Round and round, from none of them.
            const last = choices.length - 1;
            setActive(
              down
                ? active === undefined || active === last
                  ? 0
                  : active + 1
                : active === undefined || active === 0
                  ? last
                  : active - 1,
            );
          } else if (key === "Enter" && active !== undefined) {
            choose(active);
          } else if (key === "Escape") {
            show(undefined);
          } else {
            return;
          }
          // The key is spent: no form submits, nor does a dialog close.
          event.preventDefault();
          event.stopPropagation();
        }}
      />
      {open && (
        <Listbox
          id={listId}
          anchor={field}
          aria-label="Suggestions"
          choices={choices}
          chosen={undefined}
          active={active}
          onActive={setActive}
          onChoose={choose}
          onDismiss={() => {
            show(undefined);
          }}
        />
      )}
    </div>
  );
}
