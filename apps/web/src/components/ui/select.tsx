import { ChevronDown } from "lucide-react";
import {
  Children,
  Fragment,
  isValidElement,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { cn } from "@/lib/utils.ts";

import { Listbox, nextEnabled, optionId, type Choice } from "./listbox.tsx";

/** What a Select tells its handlers: a native select's event, in short. */
export interface SelectEvent {
  type: "change" | "blur";
  target: SelectTarget;
  currentTarget: SelectTarget;
}

interface SelectTarget {
  /** Not "select-one", for which react-hook-form reads the `<option>`s. */
  type: "select";
  name: string;
  value: string;
}

/**
 * What a Select's `ref` holds. react-hook-form reads and writes `value` and
 * calls `focus` on it, as it would on a native select.
 */
export interface SelectHandle {
  readonly type: "select";
  readonly name: string;
  value: string;
  focus: () => void;
}

export interface SelectProps extends Omit<
  ComponentProps<"button">,
  | "children"
  | "defaultValue"
  | "onBlur"
  | "onChange"
  | "onClick"
  | "onKeyDown"
  | "onKeyUp"
  | "ref"
  | "role"
  | "type"
  | "value"
> {
  /** `<option>`s and `<optgroup>`s, as a native select has them. */
  children?: ReactNode;
  /** The value chosen, where the parent keeps it. */
  value?: string | number | undefined;
  /** The value first chosen, where the parent does not. */
  defaultValue?: string | number | undefined;
  /** An option whose value is not "" must be chosen before its form submits. */
  required?: boolean | undefined;
  onChange?: ((event: SelectEvent) => unknown) | undefined;
  onBlur?: ((event: SelectEvent) => unknown) | undefined;
  ref?: Ref<SelectHandle> | undefined;
}

/** How long a pause starts type-ahead afresh. */
const typeAheadPause = 700;
/** How far Page Up and Page Down go. */
const pageOfOptions = 10;

function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((each) =>
      typeof each === "string" || typeof each === "number"
        ? String(each)
        : isValidElement<{ children?: ReactNode }>(each)
          ? textOf(each.props.children)
          : "",
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** The choices that `<option>`s and `<optgroup>`s describe. */
function choicesOf(
  children: ReactNode,
  group?: { label: string | undefined; disabled: boolean },
): Choice[] {
  return Children.toArray(children).flatMap((child): Choice[] => {
    if (isValidElement<ComponentProps<"option">>(child)) {
      const { props, type } = child;
      if (type === "option") {
        const text = textOf(props.children);
        return [
          {
            value: String(props.value ?? text),
            text,
            disabled: props.disabled === true || group?.disabled === true,
            group: group?.label,
          },
        ];
      }
      if (type === "optgroup") {
        return choicesOf(props.children, {
          label: props.label,
          disabled: props.disabled === true,
        });
      }
      if (type === Fragment) {
        return choicesOf(props.children, group);
      }
    }
    // They are read, never rendered, so a component's could not be seen.
    throw new Error("A Select holds only <option> and <optgroup> elements.");
  });
}

/**
 * A dropdown in the app's own style, to use wherever a native `<select>`
 * would do: it takes the same props and `<option>`s, tells `onChange` the
 * same `event.target.value`, and works with react-hook-form's `register`.
 * `className` lays it out among its neighbours (`w-auto`, `flex-1`).
 *
 * A select-only combobox: focus stays on the button, arrows, Home, End and
 * typing move through the list, Enter, Space and Tab choose, and Escape
 * closes the list alone.
 */
export function Select({
  children,
  className,
  name = "",
  value,
  defaultValue,
  required = false,
  disabled,
  onChange,
  onBlur,
  ref,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  ...props
}: SelectProps) {
  const ownId = useId();
  const listId = `${ownId}-list`;
  const problemId = `${ownId}-problem`;
  const button = useRef<HTMLButtonElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [kept, setKept] = useState(defaultValue);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<number>();
  // The words of its `<label>`, for the list; read as it opens.
  const [label, setLabel] = useState("");
  const [missing, setMissing] = useState(false);

  const choices = choicesOf(children);
  const firstEnabled = nextEnabled(choices, 0, 1);
  // Left to itself it starts on its first option, as a native one does.
  const wanted = String(
    value ??
      kept ??
      (firstEnabled === undefined ? "" : choices[firstEnabled]?.value),
  );
  const found = choices.findIndex((choice) => choice.value === wanted);
  const chosen = found === -1 ? undefined : found;
  const current = chosen === undefined ? undefined : choices[chosen];
  const shown = current?.text ?? "";
  const unanswered = missing && wanted === "";
  // Holds its width whichever option is chosen, as a native one does.
  const widest = choices.reduce(
    (longest, { text }) => (text.length > longest.length ? text : longest),
    "",
  );

  // What the handle reads between renders.
  const now = useRef({ name, value: wanted });
  useLayoutEffect(() => {
    now.current = { name, value: wanted };
  });
  const handle = useRef<SelectHandle>(null);
  useImperativeHandle(
    ref,
    () =>
      // One for life: react-hook-form tells fields apart by it.
      (handle.current ??= {
        type: "select",
        get name() {
          return now.current.name;
        },
        get value() {
          return now.current.value;
        },
        set value(next) {
          now.current.value = next;
          setKept(next);
        },
        focus: () => {
          button.current?.focus();
        },
      }),
    [],
  );

  const tell = (
    type: SelectEvent["type"],
    handler: SelectProps["onChange"],
    to: string,
  ) => {
    const target: SelectTarget = { type: "select", name, value: to };
    handler?.({ type, target, currentTarget: target });
  };

  const show = (at = chosen ?? firstEnabled) => {
    // A <fieldset> may have disabled it.
    if (button.current?.matches(":disabled") === false) {
      typed.current.text = "";
      setActive(at);
      setLabel(
        [...button.current.labels]
          .map(({ textContent }) => textContent.trim())
          .join(" "),
      );
      setOpen(true);
    }
  };

  const choose = (index: number | undefined) => {
    setOpen(false);
    const choice = index === undefined ? undefined : choices[index];
    if (
      choice === undefined ||
      choice.disabled ||
      choice.value === wanted ||
      button.current?.matches(":disabled") !== false
    ) {
      return;
    }
    if (value === undefined) {
      now.current.value = choice.value;
      setKept(choice.value);
    }
    setMissing(false);
    tell("change", onChange, choice.value);
  };

  /** Goes to the next option that starts with what has been typed. */
  const typeAhead = (key: string, time: number) => {
    const before =
      time - typed.current.at > typeAheadPause ? "" : typed.current.text;
    const letter = key.toLowerCase();
    const text = before + letter;
    typed.current = { text, at: time };
    // One letter again and again goes round the options it starts.
    const same = text === letter.repeat(text.length);
    const sought = same ? letter : text;
    const from = (open ? active : chosen) ?? -1;
    const start = same ? from + 1 : Math.max(from, 0);
    const match = choices
      .map((_, step) => (start + step) % choices.length)
      .find((index) => {
        const choice = choices[index];
        return (
          choice?.disabled === false &&
          choice.text.toLowerCase().startsWith(sought)
        );
      });
    if (match !== undefined) {
      setActive(match);
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const { key } = event;
    if (event.ctrlKey || event.metaKey) {
      return;
    }
    const typing =
      typed.current.text !== "" &&
      event.timeStamp - typed.current.at <= typeAheadPause;
    if (key.length === 1 && !event.altKey && (key !== " " || typing)) {
      if (!open) {
        show();
      }
      typeAhead(key, event.timeStamp);
    } else if (open) {
      const from = active ?? -1;
      const last = choices.length - 1;
      const move = (to: number, step: 1 | -1) => {
        // Past either end of what can be chosen, it stays where it is.
        setActive(nextEnabled(choices, to, step) ?? active);
      };
      switch (key) {
        case "ArrowDown":
          move(from + 1, 1);
          break;
        case "ArrowUp":
          if (event.altKey) {
            choose(active);
          } else {
            move(from - 1, -1);
          }
          break;
        case "Home":
          move(0, 1);
          break;
        case "End":
          move(last, -1);
          break;
        case "PageDown":
          setActive(
            nextEnabled(choices, Math.min(from + pageOfOptions, last), 1) ??
              nextEnabled(choices, last, -1),
          );
          break;
        case "PageUp":
          setActive(
            nextEnabled(choices, Math.max(from - pageOfOptions, 0), -1) ??
              firstEnabled,
          );
          break;
        case "Enter":
        case " ":
          choose(active);
          break;
        case "Escape":
          setOpen(false);
          break;
        case "Tab":
          // Chooses, and goes on to the next field.
          choose(active);
          return;
        default:
          return;
      }
    } else {
      switch (key) {
        case "ArrowDown":
        case "ArrowUp":
        case "Enter":
        case " ":
          show();
          break;
        case "Home":
          show(firstEnabled);
          break;
        case "End":
          show(nextEnabled(choices, choices.length - 1, -1));
          break;
        default:
          return;
      }
    }
    // The key is spent: the page does not scroll, nor a dialog close.
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      data-slot="select"
      className={cn(
        "relative inline-flex w-full min-w-0 flex-col align-middle",
        className,
      )}
    >
      <button
        {...props}
        ref={button}
        type="button"
        role="combobox"
        value={current?.value ?? ""}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={
          open && active !== undefined ? optionId(listId, active) : undefined
        }
        aria-required={required || undefined}
        aria-invalid={invalid ?? (unanswered || undefined)}
        aria-describedby={
          [describedBy, unanswered && problemId].filter(Boolean).join(" ") ||
          undefined
        }
        className={cn(
          // The first column may shrink to nothing, so a long option never
          // pushes a form wider.
          "grid h-9 w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-lg border border-input bg-card px-3 py-1 text-left text-base font-normal text-foreground shadow-xs transition-[color,border-color,box-shadow] duration-150 outline-none hover:border-foreground/45 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30",
          // A fingertip's height on a touch screen.
          "pointer-coarse:min-h-11",
          "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
          "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        )}
        onClick={(event) => {
          // Safari does not focus a button that is pressed.
          event.currentTarget.focus({ preventScroll: true });
          if (open) {
            setOpen(false);
          } else {
            show();
          }
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          // Firefox still presses a button whose Space keydown was spent.
          if (event.key === " ") {
            event.preventDefault();
          }
        }}
        onBlur={() => {
          setOpen(false);
          tell("blur", onBlur, wanted);
        }}
      >
        <span className="grid min-w-0">
          <span className="truncate">{shown === "" ? "\u00a0" : shown}</span>
          {/* Drawn by CSS, so it is no text of the page's. */}
          <span
            aria-hidden
            data-widest={widest}
            className="invisible h-0 overflow-hidden whitespace-nowrap before:content-[attr(data-widest)]"
          />
        </span>
        <ChevronDown
          aria-hidden
          className={cn(
            "size-4 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <Listbox
          id={listId}
          anchor={button}
          // Named as the control is.
          aria-label={props["aria-label"] ?? label}
          aria-labelledby={props["aria-labelledby"]}
          choices={choices}
          chosen={chosen}
          active={active}
          onActive={setActive}
          onChoose={choose}
          onDismiss={() => {
            setOpen(false);
          }}
        />
      )}
      {required ? (
        // Takes part in the form's own validation, which a button cannot.
        <input
          aria-hidden
          tabIndex={-1}
          autoComplete="off"
          required
          name={name || undefined}
          value={wanted}
          disabled={disabled}
          onChange={() => undefined}
          onInvalid={(event) => {
            // Said in the app's own words, on the control that can be used.
            event.preventDefault();
            setMissing(true);
            const { form } = event.currentTarget;
            if (
              form?.querySelector(":invalid:not(fieldset)") ===
              event.currentTarget
            ) {
              button.current?.focus();
            }
          }}
          className="pointer-events-none absolute bottom-0 h-px w-full opacity-0"
        />
      ) : (
        name !== "" && (
          <input type="hidden" name={name} value={wanted} disabled={disabled} />
        )
      )}
      {unanswered && (
        <span id={problemId} className="pt-1 text-xs text-destructive">
          Choose an option.
        </span>
      )}
    </div>
  );
}
