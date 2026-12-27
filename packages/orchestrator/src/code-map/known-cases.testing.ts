// The known cases (Code Map PRD, FR-635): small repositories, each with a
// change and the lines that truly use what it changes, written down by
// hand from reading the code, before either method was run on them. Lines
// that only declare, or only mention, the name are not uses.

export interface KnownCase {
  readonly name: string;
  readonly files: Readonly<Record<string, string>>;
  /** The diff, by file. Its file is not searched. */
  readonly change: Readonly<Record<string, string>>;
  /** `path:line` of each true use. */
  readonly uses: readonly string[];
}

const lines = (...each: readonly string[]): string => `${each.join("\n")}\n`;

export const knownCases: readonly KnownCase[] = [
  {
    name: "two other modules have a function of the same name",
    files: {
      "src/dates.ts": "export function parse(text: string) { return text; }\n",
      "src/csv.ts": lines(
        "export function parse(row: string) { return row.split(','); }",
        "export const first = (row: string) => parse(row)[0];",
      ),
      "src/args.ts": lines(
        "function parse(argv: string[]) { return argv; }",
        "export const args = parse([]);",
      ),
      "src/invoice.ts": lines(
        'import { parse } from "./dates";',
        "export const due = (text: string) => parse(text);",
      ),
      "src/report.ts": lines(
        'import { parse } from "./csv";',
        "export const rows = (text: string) => text.split(';').map(parse);",
        "export const json = (text: string) => JSON.parse(text);",
      ),
    },
    change: {
      "src/dates.ts": "+export function parse(text: string, zone: string) {}",
    },
    uses: ["src/invoice.ts:1", "src/invoice.ts:2"],
  },
  {
    name: "imported under another name",
    files: {
      "src/dates.ts": "export const parse = (text: string) => text;\n",
      "src/invoice.ts": lines(
        'import { parse as parseDate } from "./dates";',
        "",
        "export const due = parseDate('1 May');",
        "export const paid = parseDate('2 May');",
      ),
    },
    change: { "src/dates.ts": "+export const parse = (text: Date) => text;" },
    uses: ["src/invoice.ts:1", "src/invoice.ts:3", "src/invoice.ts:4"],
  },
  {
    name: "re-exported through index files, once renamed",
    files: {
      "src/dates/parse.ts": "export function parse(text: string) {}\n",
      "src/dates/index.ts": 'export { parse as parseDate } from "./parse";\n',
      "src/index.ts": 'export * from "./dates";\n',
      "src/app.ts": lines(
        'import { parseDate } from "./index";',
        "parseDate('now');",
      ),
      "src/other.ts": "export const parse = 1;\nconsole.log(parse);\n",
    },
    change: { "src/dates/parse.ts": "+export function parse(text: Date) {}" },
    uses: ["src/dates/index.ts:1", "src/app.ts:1", "src/app.ts:2"],
  },
  {
    name: "a common word in comments, strings, properties and prose",
    files: {
      "src/run.ts": "export function run() {}\n",
      "src/start.ts": lines(
        'import { run } from "./run";',
        "// run it once the queue has run",
        "const text = 'run';",
        "const options = { run: true };",
        "run();",
      ),
      "src/queue.ts": lines(
        "export class Queue {",
        "  run() {}",
        "}",
        "new Queue().run();",
      ),
      "README.md": "To run it, run `pnpm run dev`.\n",
    },
    change: { "src/run.ts": "+export function run(now: boolean) {}" },
    uses: ["src/start.ts:1", "src/start.ts:5"],
  },
  {
    name: "shadowed by a parameter and a local",
    files: {
      "src/total.ts": "export const total = () => 1;\n",
      "src/basket.ts": lines(
        'import { total } from "./total";',
        "export const shown = (total: number) => `${total}`;",
        "export function sum() {",
        "  const total = 2;",
        "  return total;",
        "}",
        "export const all = total();",
      ),
    },
    change: { "src/total.ts": "+export const total = () => 2;" },
    uses: ["src/basket.ts:1", "src/basket.ts:7"],
  },
  {
    name: "through a tsconfig path and a workspace package",
    files: {
      "tsconfig.json":
        '{ "compilerOptions": { "paths": { "@/*": ["./web/*"] } } }\n',
      "packages/money/package.json":
        '{ "name": "@shop/money", "exports": { ".": "./src/index.ts" } }\n',
      "packages/money/src/index.ts": 'export * from "./format.ts";\n',
      "packages/money/src/format.ts": "export function format() {}\n",
      "web/price.ts": lines(
        'import { format } from "@shop/money";',
        "export const price = format();",
      ),
      "web/date.ts": lines(
        'import { format } from "date-fns";',
        "export const date = format();",
      ),
      "web/page.ts": lines(
        'import { format as money } from "@/money";',
        "money();",
      ),
      "web/money.ts": 'export { format } from "@shop/money";\n',
    },
    change: { "packages/money/src/format.ts": "+export function format(a) {}" },
    uses: [
      "web/price.ts:1",
      "web/price.ts:2",
      "web/money.ts:1",
      "web/page.ts:1",
      "web/page.ts:2",
    ],
  },
  {
    name: "a default export, imported under whatever name",
    files: {
      "src/button.tsx": "export default function Button() { return null; }\n",
      "src/page.tsx": lines(
        'import Primary from "./button";',
        "export const page = <Primary />;",
      ),
      "src/form.tsx": lines(
        'import { Button } from "some-library";',
        "export const form = <Button />;",
      ),
    },
    change: {
      "src/button.tsx": "+export default function Button({ size }) {}",
    },
    uses: ["src/page.tsx:1", "src/page.tsx:2"],
  },
  {
    name: "CommonJS, whole and taken apart",
    files: {
      "lib/tax.js": "function rate() {}\nmodule.exports = { rate };\n",
      "lib/a.js": lines(
        'const { rate } = require("./tax");',
        "exports.a = rate();",
      ),
      "lib/b.js": lines(
        'const tax = require("./tax");',
        "exports.b = tax.rate();",
        "exports.c = { rate: 5 };",
      ),
    },
    change: { "lib/tax.js": "+function rate(country) {}" },
    uses: ["lib/a.js:1", "lib/a.js:2", "lib/b.js:2"],
  },
  {
    name: "a removed type, still imported",
    files: {
      "src/types.ts": "export interface Other {}\n",
      "src/user.ts": lines(
        'import type { User } from "./types";',
        "export const name = (user: User) => user;",
      ),
      "src/admin.ts": lines(
        "interface User { admin: true }",
        "export const admin: User = { admin: true };",
      ),
    },
    change: { "src/types.ts": "-export interface User {}" },
    uses: ["src/user.ts:1", "src/user.ts:2"],
  },
];
