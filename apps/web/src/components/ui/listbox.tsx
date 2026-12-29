import { Check } from "lucide-react";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";

import { cn } from "@/lib/utils.ts";

/** One line of a dropdown list. */
export interface Choice {
  value: string;
  text: string;
  disabled: boolean;
  /** The heading it is listed under; neighbours with the same one share it. */
  group?: string | undefined;
  /** Said more quietly after the text. */
  note?: string | undefined;
}

/** Between the list and the control it hangs from, in pixels. */
const gap = 4;
/** Between the list and the window's edge. */
const margin = 8;
/** However little room there is, a row or two can be read. */
const leastHeight = 96;

/** Hangs `list` under `anchor`, or over it where there is more room. */
function place(list: HTMLElement, anchor: HTMLElement): void {
  const at = anchor.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const scrolled = list.scrollTop;
  list.style.minWidth = `${String(Math.min(at.width, clientWidth - 2 * margin))}px`;
  // Its own height first, which the class caps.
  list.style.maxHeight = "";
  const wanted = list.offsetHeight;
  const below = clientHeight - at.bottom - gap - margin;
  const above = at.top - gap - margin;
  const over = wanted > below && above > below;
  const height = Math.min(wanted, Math.max(over ? above : below, leastHeight));
  list.style.maxHeight = `${String(height)}px`;
  list.style.top = `${String(over ? at.top - gap - height : at.bottom + gap)}px`;
  list.style.left = `${String(
    Math.max(
      margin,
      Math.min(at.left, clientWidth - margin - list.offsetWidth),
    ),
  )}px`;
  list.scrollTop = scrolled;
}

/** The id of the option at `index` of the list called `listId`. */
export function optionId(listId: string, index: number): string {
  return `${listId}-${String(index)}`;
}

/** The nearest option that can be chosen, from `from` in steps of `step`. */
export function nextEnabled(
  choices: readonly Choice[],
  from: number,
  step: 1 | -1,
): number | undefined {
  for (let at = from; at >= 0 && at < choices.length; at += step) {
    if (choices[at]?.disabled === false) {
      return at;
    }
  }
  return undefined;
}

/**
 * The list of a dropdown (Select, SuggestInput), drawn while it is open.
 * Focus stays on `anchor`, which names the option it is on with
 * aria-activedescendant and handles the keys.
 *
 * It is a popover rather than a portal to `<body>`: the browser draws it
 * over everything, unclipped by scrolling cards, while it stays inside the
 * modal `<dialog>` it was opened from, outside which everything is inert.
 */
export function Listbox({
  id,
  anchor,
  choices,
  chosen,
  active,
  onActive,
  onChoose,
  onDismiss,
  ...label
}: {
  id: string;
  /** The control it belongs to. */
  anchor: RefObject<HTMLElement | null>;
  choices: readonly Choice[];
  /** The index of the option now in force, if any. */
  chosen: number | undefined;
  /** The index of the option the keyboard or pointer is on, if any. */
  active: number | undefined;
  onActive: (index: number) => void;
  onChoose: (index: number) => void;
  /** Pressed outside. */
  onDismiss: () => void;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);

  // Every render, as its choices or the page around it may have changed.
  useLayoutEffect(() => {
    const list = ref.current;
    if (list === null || anchor.current === null) {
      return;
    }
    // jsdom has no popovers; there it is an ordinary element.
    if (
      typeof list.showPopover === "function" &&
      !list.matches(":popover-open")
    ) {
      list.showPopover();
    }
    place(list, anchor.current);
  });

  useLayoutEffect(() => {
    if (active !== undefined) {
      document
        .getElementById(optionId(id, active))
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [id, active]);

  const dismiss = useEffectEvent(onDismiss);
  useEffect(() => {
    const follow = (event: Event) => {
      const list = ref.current;
      if (
        list !== null &&
        anchor.current !== null &&
        !(event.target instanceof Node && list.contains(event.target))
      ) {
        place(list, anchor.current);
      }
    };
    const press = ({ target }: Event) => {
      const control = anchor.current;
      // The control, and a press on its label, which the browser passes on
      // to it, open and close the list themselves.
      const own =
        target instanceof Node &&
        (ref.current?.contains(target) === true ||
          control?.contains(target) === true ||
          (control instanceof HTMLButtonElement &&
            [...control.labels].some((each) => each.contains(target))));
      if (!own) {
        dismiss();
      }
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    document.addEventListener("pointerdown", press, true);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      document.removeEventListener("pointerdown", press, true);
    };
  }, [anchor]);

  const option = (choice: Choice, index: number) => (
    <div
      key={index}
      id={optionId(id, index)}
      role="option"
      aria-selected={index === chosen}
      {...(choice.disabled && { "aria-disabled": true })}
      data-value={choice.value}
      className={cn(
        "flex min-h-8 cursor-pointer items-center gap-2 rounded-md px-2 py-1 pointer-coarse:min-h-11",
        // The outline is for Windows Contrast Themes, which drop the fill.
        index === active &&
          "bg-accent text-accent-foreground outline-2 -outline-offset-2 outline-transparent",
        choice.disabled && "cursor-not-allowed text-muted-foreground",
      )}
      onPointerMove={() => {
        if (!choice.disabled && index !== active) {
          onActive(index);
        }
      }}
      onClick={() => {
        if (!choice.disabled) {
          onChoose(index);
        }
      }}
    >
      <Check
        aria-hidden
        className={cn("size-4 shrink-0", index !== chosen && "invisible")}
      />
      <span className="min-w-0 wrap-anywhere">
        {choice.text === "" ? "\u00a0" : choice.text}
      </span>
      {choice.note !== undefined && (
        <span className="ml-auto text-xs text-muted-foreground">
          {choice.note}
        </span>
      )}
    </div>
  );

  // Neighbours under one heading, in the order given.
  const runs: { group: string | undefined; from: number; to: number }[] = [];
  choices.forEach(({ group }, index) => {
    const last = runs.at(-1);
    if (last === undefined || last.group !== group) {
      runs.push({ group, from: index, to: index + 1 });
    } else {
      last.to = index + 1;
    }
  });

  return (
    <div
      ref={ref}
      id={id}
      role="listbox"
      popover="manual"
      data-slot="listbox"
      // Scrolled by the control's keys, so never a stop of its own.
      tabIndex={-1}
      {...label}
      // Drawn only while it is open, so shown wherever it is drawn: a
      // browser without popovers hides one it cannot open (jsdom does).
      style={{ display: "block" }}
      className="pointer-events-auto fixed inset-auto m-0 max-h-80 max-w-[min(32rem,calc(100vw-1rem))] overflow-x-hidden overflow-y-auto overscroll-contain rounded-lg border bg-popover p-1 text-left text-sm font-normal whitespace-normal text-popover-foreground shadow-lg motion-safe:animate-[listbox-in_120ms_var(--ease-out-quart)]"
      // Keeps focus on the control.
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      // Inside a <label>, a press would be passed on to the control.
      onClick={(event) => {
        event.preventDefault();
      }}
    >
      {runs.map(({ group, from, to }) => {
        const options = choices
          .slice(from, to)
          .map((choice, index) => option(choice, from + index));
        return group === undefined ? (
          <Fragment key={from}>{options}</Fragment>
        ) : (
          <div key={from} role="group" aria-label={group}>
            <div
              aria-hidden
              className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground"
            >
              {group}
            </div>
            {options}
          </div>
        );
      })}
    </div>
  );
}
