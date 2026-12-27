import { describe, expect, it } from "vitest";

import { dialectOf } from "./facts.ts";
import { parseFile } from "./parse.ts";

// What the Code Map reads of one file (Code Map PRD, FR-527).

const script = (text: string, dialect: "ts" | "tsx" | "js" | "dts" = "ts") =>
  parseFile(text, dialect);
const declaredIn = (text: string) =>
  script(text).links.declared.map(({ name, kind, line }) => [name, kind, line]);

describe("the dialect of a file", () => {
  it.each([
    ["src/a.ts", "ts"],
    ["src/a.mts", "ts"],
    ["src/a.tsx", "tsx"],
    ["src/a.d.ts", "dts"],
    ["src/a.cjs", "js"],
    ["src/a.jsx", "js"],
    ["package.json", "package"],
    ["apps/web/tsconfig.app.json", "tsconfig"],
    ["src/a.py", undefined],
    ["data.json", undefined],
    ["src/ts", undefined],
  ])("of %s is %s", (path, dialect) => {
    expect(dialectOf(path)).toBe(dialect);
  });
});

describe("what a file declares", () => {
  it("has every kind of declaration, with its line", () => {
    expect(
      declaredIn(
        "export function a() {}\nclass B { public go() {} }\ninterface C { size: number }\ntype D = 1;\nenum E { X }\nconst { f, g: [h] } = x;\nnamespace N { export const inner = 1 }\nexport default class {}\n",
      ),
    ).toEqual(
      expect.arrayContaining([
        ["a", "top", 1],
        ["B", "top", 2],
        ["go", "member", 2],
        ["C", "top", 3],
        ["size", "member", 3],
        ["D", "top", 4],
        ["E", "top", 5],
        ["f", "top", 6],
        ["h", "top", 6],
        ["N", "top", 7],
        ["inner", "member", 7],
        ["default", "top", 8],
      ]),
    );
  });

  it("gives a declaration another hash when its text changes, and only then", () => {
    const hash = (text: string) => script(text).links.declared[0]?.hash;
    expect(hash("function a() { return 1; }")).toBe(
      hash("\n\nfunction a() { return 1; }"),
    );
    expect(hash("function a() { return 1; }")).not.toBe(
      hash("function a() { return 2; }"),
    );
  });
});

describe("what a file imports and exports", () => {
  it("has renames, defaults, namespaces, types and re-exports", () => {
    const { links } = script(
      'import d, { a as b, type T } from "./x";\nimport * as n from "./n";\nexport { a as c } from "./x";\nexport * from "./y";\nexport * as z from "./z";\nconst own = 1;\nexport { own as given };\nexport default own;\n',
    );
    expect(
      links.imports.map(({ local, imported, from }) => [local, imported, from]),
    ).toEqual([
      ["d", "default", "./x"],
      ["b", "a", "./x"],
      ["T", "T", "./x"],
      ["n", "*", "./n"],
    ]);
    expect(links.exports).toMatchObject([
      { name: "c", from: "./x", imported: "a" },
      { name: "*", from: "./y" },
      { name: "z", from: "./z", imported: "*" },
      { name: "given", local: "own" },
      { name: "default", local: "own" },
    ]);
    expect(links.module).toBe(true);
  });

  it("reads require, dynamic imports, import types and CommonJS exports", () => {
    const { links } = script(
      'const { a: b } = require("./x");\nconst whole = require("./w");\nasync function f() { const { c } = await import("./y"); (await import("./z")).go(); }\nmodule.exports = { b, late: () => 1 };\nexports.more = whole;\n',
      "js",
    );
    expect(
      links.imports.map(({ local, imported, from, required }) => [
        local,
        imported,
        from,
        required === true,
      ]),
    ).toEqual([
      ["b", "a", "./x", false],
      ["whole", "*", "./w", true],
      ["", "c", "./y", false],
      ["", "go", "./z", false],
    ]);
    expect(links.exports.map(({ name }) => name)).toEqual([
      "b",
      "late",
      "more",
    ]);
    expect(links.module).toBe(true);
    expect(
      script('type A = import("./x").Basket;').links.imports[0],
    ).toMatchObject({ imported: "Basket", from: "./x" });
  });
});

describe("what a file uses", () => {
  it("tells a name of its top level from one shadowed by a parameter, a block, a catch, a loop or a type parameter", () => {
    const { uses } = script(
      [
        'import { a } from "./a";', // 1
        "a();", // 2
        "function p(a: number) { return a; }", // 3
        "{ const a = 1; a; }", // 4
        "try {} catch (a) { a; }", // 5
        "for (const a of []) a;", // 6
        "type G<a> = a[];", // 7
        "function v() { a; { var a = 1; } }", // 8
        "const o = { a };", // 9
        "const q = { a: 1 }; q.a;", // 10
        "export { a };", // 11
      ].join("\n"),
    );
    expect(uses.top["a"]).toEqual([2, 9, 11]);
    expect(uses.members["a"]).toEqual([10]);
    expect(uses.through["q.a"]).toEqual([10]);
  });

  it("reads JSX, type positions, decorators and namespaces, not the names of tags of HTML", () => {
    const { uses } = script(
      'import { Card, Props, mark } from "./ui";\nimport * as ui from "./ui";\nconst x: Props = 1;\n@mark class K {}\nexport const y = <Card><div title={x}><ui.Button /></div></Card>;\nlet z: typeof Card;\n',
      "tsx",
    );
    expect(uses.top["Card"]).toEqual([5, 6]);
    expect(uses.top["Props"]).toEqual([3]);
    expect(uses.top["mark"]).toEqual([4]);
    expect(uses.through["ui.Button"]).toEqual([5]);
    expect(uses.globals["div"]).toBeUndefined();
  });

  it("holds names every object has, such as constructor and __proto__", () => {
    const { uses } = script("x.constructor; x.__proto__;");
    expect(Object.keys(uses.members).sort()).toEqual([
      "__proto__",
      "constructor",
    ]);
  });
});

it("reads tsconfig.json with comments, and package.json's exports", () => {
  expect(
    parseFile(
      '{ // ours\n "extends": "./base.json", "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] }, } }',
      "tsconfig",
    ).tsconfig,
  ).toEqual({
    extends: ["./base.json"],
    baseUrl: ".",
    paths: { "@/*": ["src/*"] },
  });
  expect(
    parseFile(
      '{ "name": "@shop/dates", "main": "dist/index.js", "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" }, "./testing": "./src/testing.ts" } }',
      "package",
    ).package,
  ).toEqual({
    name: "@shop/dates",
    entries: ["dist/index.js"],
    exports: {
      ".": ["./dist/index.d.ts", "./dist/index.js"],
      "./testing": ["./src/testing.ts"],
    },
  });
});

it("leaves a minified file empty, and says so", () => {
  const facts = script(`const a=1;${"a;".repeat(4000)}`, "js");
  expect(facts.minified).toBe(true);
  expect(facts.uses.top).toEqual({});
});
