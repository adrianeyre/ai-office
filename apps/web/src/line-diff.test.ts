import { describe, expect, it } from "vitest";

import { lineDiff } from "./line-diff.ts";

// The Guidelines card's difference between a version awaiting approval
// and the one approved, line by line.

describe("a line-by-line difference", () => {
  it("keeps the lines both share, and marks those taken out and put in", () => {
    expect(
      lineDiff(
        "Use pnpm.\nWrite tests.\nNo any.\n",
        "Use pnpm.\nNo any.\nShip.\n",
      ),
    ).toEqual([
      { kind: "same", text: "Use pnpm." },
      { kind: "removed", text: "Write tests." },
      { kind: "same", text: "No any." },
      { kind: "added", text: "Ship." },
    ]);
  });

  it("shows a changed line as taken out, then put in", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "B" },
      { kind: "same", text: "c" },
    ]);
  });

  it("puts in every line of a new file, and nothing of an empty one", () => {
    expect(lineDiff("", "One.\nTwo.\n")).toEqual([
      { kind: "added", text: "One." },
      { kind: "added", text: "Two." },
    ]);
    expect(lineDiff("", "")).toEqual([]);
    expect(lineDiff("Same.\r\n", "Same.\n")).toEqual([
      { kind: "same", text: "Same." },
    ]);
  });

  it("sets the ends of a long text aside, and gives up matching what is too long to", () => {
    const lines = (count: number, prefix = "line") =>
      Array.from({ length: count }, (_, at) => `${prefix} ${String(at)}`);
    const long = lines(50_000);
    const edited = long.with(25_000, "changed");
    expect(
      lineDiff(long.join("\n"), edited.join("\n")).filter(
        ({ kind }) => kind !== "same",
      ),
    ).toEqual([
      { kind: "removed", text: "line 25000" },
      { kind: "added", text: "changed" },
    ]);
    const other = lineDiff(
      lines(4_000).join("\n"),
      lines(4_000, "other").join("\n"),
    );
    expect(other.filter(({ kind }) => kind === "removed")).toHaveLength(4_000);
    expect(other.filter(({ kind }) => kind === "added")).toHaveLength(4_000);
  });
});
