import { describe, expect, it } from "vitest";

import { changedNames } from "./dependent-names.ts";

// The names a pull request changes or removes, by fixed rules from its
// diff (PRD FR-196), in each language they are read in.

/** The names of one file's diff: a removed one is marked with a `-`. */
const names = (path: string, ...patch: string[]): string[] =>
  changedNames([{ path, patch: patch.join("\n") }])
    .map(({ name, removed }) => `${removed ? "-" : ""}${name}`)
    .sort();

const hunk = "@@ -1,9 +1,9 @@";

describe("the names a diff changes or removes", () => {
  it.each([
    [
      "TypeScript",
      "src/a.ts",
      {
        added: ["export function total(items: Item[]): number {"],
        changed: [
          "export const total = (a: number) => a;",
          "export const total = (a: string) => a;",
        ],
        removed: ["export class total {"],
        renamed: ["interface total {", "interface sum {"],
        inside: [
          "export async function total(",
          "  items: Item[],",
          "): Promise<number> {",
          "  const id = 1;",
        ],
      },
    ],
    [
      "Python",
      "src/a.py",
      {
        added: ["def total(items):"],
        changed: ["async def total(a):", "async def total(a, b):"],
        removed: ["class total(Base):"],
        renamed: ["def total(a):", "def sum(a):"],
        inside: [
          "def total(",
          "    items,",
          ") -> int:",
          "    first = items[0]",
        ],
      },
    ],
    [
      "Go",
      "a.go",
      {
        added: ["func total(items []Item) int {"],
        changed: [
          "func (b *Basket) total() int {",
          "func (b *Basket) total() int64 {",
        ],
        removed: ["type total struct {"],
        renamed: ["const total = 1", "const sum = 1"],
        inside: ["func total(", "\titems []Item,", ") int {", "\tid := 1"],
      },
    ],
    [
      "Rust",
      "src/a.rs",
      {
        added: ["pub(crate) fn total(items: &[Item]) -> u32 {"],
        changed: [
          "pub async fn total() -> u32 {",
          "pub async fn total() -> u64 {",
        ],
        removed: ["struct total {"],
        renamed: ["pub const total: u32 = 1;", "pub const sum: u32 = 1;"],
        inside: [
          "fn total<T>(items: &[T]) -> u32",
          "where",
          "    T: Item,",
          "{",
          "    let id = 1;",
        ],
      },
    ],
    [
      "Java",
      "src/A.java",
      {
        added: ["    public static <T> List<T> total(T first) {"],
        changed: [
          "    @Override public int total() {",
          "    @Override public long total() {",
        ],
        removed: ["final class total extends Base {"],
        renamed: [
          "    public static final int total = 1;",
          "    public static final int sum = 1;",
        ],
        inside: ["    public int total(", "        int first", "    ) {"],
      },
    ],
  ] as const)(
    "%s: added, changed, removed and renamed declarations, and the one a change is inside",
    (_language, path, lines) => {
      const [before, after] = lines.changed;
      const [old, renamed] = lines.renamed;
      expect(
        names(path, hunk, ...lines.added.map((line) => `+${line}`)),
      ).toEqual(["total"]);
      expect(names(path, hunk, `-${before}`, `+${after}`)).toEqual(["total"]);
      expect(names(path, hunk, `-${lines.removed[0]}`)).toEqual(["-total"]);
      expect(names(path, hunk, `-${old}`, `+${renamed}`)).toEqual([
        "-total",
        "sum",
      ]);
      expect(
        names(
          path,
          hunk,
          ...lines.inside.map((line) => ` ${line}`),
          "+            again()",
        ),
      ).toEqual(["total"]);
    },
  );

  it("takes the declaration a change is inside from the hunk's header", () => {
    expect(
      names(
        "src/a.ts",
        "@@ -40,3 +40,3 @@ export function checkout(basket: Basket) {",
        "   const a = 1;",
        "-  return a;",
        "+  return a + 1;",
      ),
    ).toEqual(["checkout"]);
    // One already ended before the change is not around it.
    expect(
      names(
        "src/a.ts",
        "@@ -40,3 +40,4 @@ export function checkout(basket: Basket) {",
        "   return 1;",
        " }",
        " ",
        "+run();",
      ),
    ).toEqual([]);
  });

  it("gives no name for an indented local, and one for an indented public or exported declaration", () => {
    expect(
      names("src/a.ts", hunk, "+  const id = 1;", "+  function inner() {"),
    ).toEqual([]);
    expect(
      names(
        "src/a.ts",
        hunk,
        "+  public async total(): Promise<number> {",
        "+  public static readonly limit = 3;",
        "+  export const nested = 1;",
        "+  private hidden() {",
        "+  public constructor() {",
      ),
    ).toEqual(["limit", "nested", "total"]);
    expect(names("a.py", hunk, "+    def method(self):")).toEqual([]);
    expect(names("a.go", hunk, "+\tconst id = 1")).toEqual([]);
    expect(names("a.rs", hunk, "+    fn hidden() {")).toEqual([]);
    expect(names("a.rs", hunk, "+    pub fn shown() {")).toEqual(["shown"]);
    expect(
      names("A.java", hunk, "+    private int hidden() {", "+    int id = 1;"),
    ).toEqual([]);
  });

  it("names the public class around a private member's change, not the member", () => {
    expect(
      names(
        "A.java",
        hunk,
        " public class Basket {",
        "     public int size() {",
        "         return 1;",
        "     }",
        "     private int total() {",
        "+        return 2;",
      ),
    ).toEqual(["Basket"]);
  });

  it("reads the members of a Go const or type group as top-level", () => {
    expect(
      names(
        "a.go",
        "@@ -3,4 +3,4 @@ const (",
        " \tSmall = iota",
        "-\tMedium",
        "+\tLarge",
        " )",
        "+var x = 1",
      ),
    ).toEqual(["-Medium", "Large"]);
  });

  it("reads constants, generators, enums and default exports", () => {
    expect(
      names(
        "a.tsx",
        hunk,
        "+export default class extends Base {",
        "+export default function App() {",
        "+export const enum Size {",
        "+function* walk() {",
        "+export declare abstract class Shape {",
        "+export type { Other } from './other';",
        "+import { thing } from './thing';",
      ),
    ).toEqual(["App", "Shape", "Size", "walk"]);
    expect(
      names("a.py", hunk, "+MAX_ITEMS: int = 3", "+lower = 3", "+A == b"),
    ).toEqual(["MAX_ITEMS"]);
  });

  it("does not call a name removed that its file still declares, and does one its file moved elsewhere", () => {
    expect(
      names(
        "a.ts",
        hunk,
        "-export function total() {}",
        "@@ -30,1 +30,2 @@",
        "+export function total() {}",
      ),
    ).toEqual(["total"]);
    expect(
      changedNames([
        { path: "a.ts", patch: `${hunk}\n-export function total() {}` },
        { path: "b.ts", patch: `${hunk}\n+export function total() {}` },
      ]),
    ).toEqual([{ name: "total", removed: true }]);
  });

  it("gives none for a file with no diff, or in a language it does not read", () => {
    expect(changedNames([{ path: "a.ts", patch: null }])).toEqual([]);
    expect(names("README.md", hunk, "+const total = 1;")).toEqual([]);
    expect(names("Makefile", hunk, "+const total = 1;")).toEqual([]);
    expect(names("a.constructor", hunk, "+const total = 1;")).toEqual([]);
  });

  it("reads a very long line quickly", () => {
    const started = performance.now();
    names(
      "a.java",
      hunk,
      `+public ${"a ".repeat(500_000)}`,
      `+${"@A(".repeat(300_000)}`,
    );
    names("a.ts", hunk, `+export ${"const ".repeat(300_000)}`);
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});
