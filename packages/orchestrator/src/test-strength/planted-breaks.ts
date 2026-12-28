import { createHash } from "node:crypto";

import { parse, type ParserPlugin } from "@babel/parser";
import type { PullRequestFile } from "@ai-office/github";
import {
  maxBreakText,
  maxPlantedBreaks,
  type PlantedBreakRule,
} from "@ai-office/shared";

import { changedFileKind } from "./paths.ts";

// Planted Breaks (Test Strength PRD, FR-414 to FR-416): small deliberate
// faults in the lines a pull request adds or changes, made by fixed rules
// and never by a Model. TypeScript and JavaScript are read as a syntax
// tree, so a rule never touches a type, a comment or a string. A break
// covers only added lines, and the code still parses with it in place.
//
// What the rules leave alone, as no test could be asked to notice it, or
// the code would not run at all: joining strings with `+`, `??`, `++` and
// `--`, a returned `null` or `undefined`, `super()`, and calls to
// `console`.
//
// The choice is spread across the changed files, a line at a time, in an
// order made from the head commit: the same commit always gives the same
// breaks.

/** Raised whenever a rule changes: each result says which it was made by. */
export const plantedBreakRulesVersion = 1;

export interface PlantedBreak {
  /** "B1" and so on, in the order they are tried. */
  readonly id: string;
  readonly path: string;
  /** The line it begins on, in the head commit. */
  readonly line: number;
  readonly rule: PlantedBreakRule;
  /** The code replaced and what replaces it, on one line, to show. */
  readonly before: string;
  readonly after: string;
  /** Where in the file it goes, and with what. */
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/** The file with a break in it. */
export const withBreak = (
  content: string,
  {
    start,
    end,
    replacement,
  }: Pick<PlantedBreak, "start" | "end" | "replacement">,
): string => content.slice(0, start) + replacement + content.slice(end);

/** What there is to measure in a pull request's changes. */
export type PlantedBreaks =
  | {
      readonly outcome: "planted";
      readonly breaks: readonly PlantedBreak[];
      /** Languages, and files, changed that no break covers. */
      readonly languages: readonly string[];
    }
  | { readonly outcome: "nothing_to_measure" }
  | {
      readonly outcome: "not_measured";
      readonly reason: string;
      readonly languages: readonly string[];
    };

/** The lines a patch adds, by their number in the new version. */
export function addedLines(patch: string): ReadonlySet<number> {
  const added = new Set<number>();
  let line = 0;
  for (const text of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
    } else if (text.startsWith("+")) {
      added.add(line);
      line += 1;
    } else if (!text.startsWith("-") && !text.startsWith("\\")) {
      line += 1;
    }
  }
  return added;
}

/**
 * The file as it was before a patch, from what it is after, and the lines
 * the patch removed, by their number then.
 */
export function beforePatch(
  content: string,
  patch: string,
): { readonly content: string; readonly removed: ReadonlySet<number> } {
  const after = content.split("\n");
  const before: string[] = [];
  const removed = new Set<number>();
  /** The next line of the new version to take, from 0. */
  let next = 0;
  for (const text of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk !== null) {
      // A hunk that leaves no lines counts from the line before it.
      const start = Number(hunk[1]) - (hunk[2] === "0" ? 0 : 1);
      before.push(...after.slice(next, start));
      next = Math.max(next, start);
    } else if (text.startsWith("-")) {
      before.push(text.slice(1));
      removed.add(before.length);
    } else if (text.startsWith("+")) {
      next += 1;
    } else if (text.startsWith(" ")) {
      before.push(text.slice(1));
      next += 1;
    }
  }
  before.push(...after.slice(next));
  return { content: before.join("\n"), removed };
}

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Node).type === "string" &&
  typeof (value as Node).start === "number";

const child = (node: Node, key: string): Node | undefined => {
  const value = node[key];
  return isNode(value) ? value : undefined;
};

const notChildren = new Set([
  "loc",
  "extra",
  "leadingComments",
  "innerComments",
  "trailingComments",
  "comments",
  "errors",
  "tokens",
]);

const childrenOf = (node: Node): Node[] =>
  Object.entries(node).flatMap(([key, value]) =>
    notChildren.has(key)
      ? []
      : Array.isArray(value)
        ? value.filter(isNode)
        : isNode(value)
          ? [value]
          : [],
  );

/** TypeScript nodes that run, or hold an expression that does. */
const runningTypeScript = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSExportAssignment",
  "TSParameterProperty",
  "TSImportEqualsDeclaration",
  "TSExternalModuleReference",
]);

/** Whether a node is only for types, so gone when the code runs. */
const typeOnly = (node: Node): boolean =>
  (node.type.startsWith("TS") && !runningTypeScript.has(node.type)) ||
  node["declare"] === true ||
  node["importKind"] === "type" ||
  node["exportKind"] === "type" ||
  // Flow's annotations, in JavaScript.
  /^(?:TypeAnnotation|TypeAlias|OpaqueType|InterfaceDeclaration|Declare|TypeParameter)/.test(
    node.type,
  );

const pluginsFor = (path: string): ParserPlugin[] => {
  const common: ParserPlugin[] = [
    "decorators-legacy",
    "explicitResourceManagement",
  ];
  return /\.[cm]?ts$/i.test(path)
    ? ["typescript", ...common]
    : /\.tsx$/i.test(path)
      ? ["typescript", "jsx", ...common]
      : ["jsx", "flow", ...common];
};

/** The file's syntax tree; undefined when it cannot be read. */
const treeOf = (path: string, content: string): Node | undefined => {
  try {
    const file: unknown = parse(content, {
      sourceType: "unambiguous",
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      allowUndeclaredExports: true,
      plugins: pluginsFor(path),
    });
    return isNode(file) ? file : undefined;
  } catch {
    return undefined;
  }
};

/** Whether `+` may be joining text: either side holds a string. */
const mayBeText = (node: Node | undefined): boolean =>
  node !== undefined &&
  (node.type === "StringLiteral" ||
    node.type === "TemplateLiteral" ||
    (node.type === "BinaryExpression" &&
      node["operator"] === "+" &&
      (mayBeText(child(node, "left")) || mayBeText(child(node, "right")))) ||
    (node.type === "ParenthesizedExpression" &&
      mayBeText(child(node, "expression"))));

const boundary: Readonly<Record<string, string>> = {
  "<": "<=",
  "<=": "<",
  ">": ">=",
  ">=": ">",
};
const direction: Readonly<Record<string, string>> = {
  "<": ">",
  "<=": ">=",
  ">": "<",
  ">=": "<=",
  "==": "!=",
  "!=": "==",
  "===": "!==",
  "!==": "===",
};
const arithmetic: Readonly<Record<string, string>> = {
  "+": "-",
  "-": "+",
  "*": "/",
  "/": "*",
  "%": "*",
  "**": "*",
  "+=": "-=",
  "-=": "+=",
  "*=": "/=",
  "/=": "*=",
  "%=": "*=",
  "**=": "*=",
};

interface Edit {
  readonly rule: PlantedBreakRule;
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
  /** What is shown, when it is more than the code replaced. */
  readonly around?: Pick<Node, "start" | "end">;
}

/** Where an operator is, between its two sides, whatever comments are there. */
const operatorAt = (
  content: string,
  from: number,
  to: number,
  operator: string,
): number | undefined => {
  let at = from;
  while (at < to) {
    if (content.startsWith("//", at) && operator !== "//") {
      const end = content.indexOf("\n", at);
      at = end === -1 ? to : end;
    } else if (content.startsWith("/*", at)) {
      const end = content.indexOf("*/", at + 2);
      at = end === -1 ? to : end + 2;
    } else if (content.startsWith(operator, at)) {
      return at;
    } else {
      at += 1;
    }
  }
  return undefined;
};

/** An expression without what only wraps it: `await`, `void`, brackets. */
const unwrapped = (node: Node | undefined): Node | undefined =>
  node === undefined
    ? undefined
    : node.type === "AwaitExpression" ||
        (node.type === "UnaryExpression" && node["operator"] === "void")
      ? unwrapped(child(node, "argument"))
      : node.type === "TSNonNullExpression" ||
          node.type === "ParenthesizedExpression"
        ? unwrapped(child(node, "expression"))
        : node;

/** Whether a call's removal is worth a test noticing. */
const removable = (statement: Node): boolean => {
  const call = unwrapped(child(statement, "expression"));
  if (
    call?.type !== "CallExpression" &&
    call?.type !== "OptionalCallExpression"
  ) {
    return false;
  }
  let callee = child(call, "callee");
  if (callee?.type === "Super" || callee?.type === "Import") {
    return false;
  }
  while (callee !== undefined) {
    const object = child(callee, "object");
    if (object === undefined) {
      break;
    }
    callee = object;
  }
  return !(callee?.type === "Identifier" && callee["name"] === "console");
};

/** What a returned value becomes; undefined to leave it as it is. */
const instead = (
  value: Node,
  content: string,
  typescript: boolean,
): string | undefined => {
  switch (value.type) {
    case "BooleanLiteral":
      return value["value"] === true ? "false" : "true";
    case "NumericLiteral":
      return value["value"] === 0 ? "1" : "0";
    case "StringLiteral":
      return value["value"] === "" ? '"broken"' : '""';
    case "ArrayExpression":
      return content.slice(value.start, value.end).replaceAll(/\s/g, "") ===
        "[]"
        ? nothing(typescript)
        : "[]";
    case "JSXElement":
    case "JSXFragment":
      return "null";
    case "NullLiteral":
      return undefined;
    case "Identifier":
      return value["name"] === "undefined" ? undefined : nothing(typescript);
    case "UnaryExpression":
      return value["operator"] === "void" ? undefined : nothing(typescript);
    // A function returned is code of its own, broken inside.
    case "ArrowFunctionExpression":
    case "FunctionExpression":
      return undefined;
    default:
      return nothing(typescript);
  }
};

/** Nothing, which TypeScript takes for any type: only a test can object. */
const nothing = (typescript: boolean): string =>
  typescript ? "undefined as never" : "undefined";

/** Every edit a node's own rules make. */
function editsOf(node: Node, content: string, typescript: boolean): Edit[] {
  const operator = node["operator"];
  switch (node.type) {
    case "BinaryExpression":
    case "LogicalExpression":
    case "AssignmentExpression": {
      const left = child(node, "left");
      const right = child(node, "right");
      if (
        left === undefined ||
        right === undefined ||
        typeof operator !== "string"
      ) {
        return [];
      }
      const at = operatorAt(content, left.end, right.start, operator);
      if (at === undefined) {
        return [];
      }
      const swap = (
        rule: PlantedBreakRule,
        by: Readonly<Record<string, string>>,
      ): Edit[] =>
        Object.hasOwn(by, operator)
          ? [
              {
                rule,
                start: at,
                end: at + operator.length,
                replacement: by[operator] ?? operator,
                around: node,
              },
            ]
          : [];
      if (node.type === "LogicalExpression") {
        return swap("logic_swapped", { "&&": "||", "||": "&&" });
      }
      const joins =
        (operator === "+" || operator === "+=") &&
        (mayBeText(left) || mayBeText(right));
      return [
        ...swap("comparison_boundary", boundary),
        ...swap("comparison_direction", direction),
        ...(joins ? [] : swap("arithmetic_swapped", arithmetic)),
      ];
    }
    case "IfStatement":
    case "WhileStatement":
    case "DoWhileStatement":
    case "ForStatement":
    case "ConditionalExpression": {
      const test = child(node, "test");
      // An equality is negated by changing its direction already.
      if (
        test === undefined ||
        (test.type === "BinaryExpression" &&
          /^[!=]==?$/.test(String(test["operator"])))
      ) {
        return [];
      }
      return [
        {
          rule: "condition_negated",
          start: test.start,
          end: test.end,
          replacement: `!(${content.slice(test.start, test.end)})`,
        },
      ];
    }
    case "ReturnStatement":
    case "ArrowFunctionExpression": {
      const value = child(
        node,
        node.type === "ReturnStatement" ? "argument" : "body",
      );
      const replacement =
        value === undefined || value.type === "BlockStatement"
          ? undefined
          : instead(value, content, typescript);
      return value === undefined || replacement === undefined
        ? []
        : [
            {
              rule: "return_replaced",
              start: value.start,
              end: value.end,
              replacement,
            },
          ];
    }
    case "ExpressionStatement":
      return removable(node)
        ? [
            {
              rule: "call_removed",
              start: node.start,
              end: node.end,
              replacement: "void 0;",
            },
          ]
        : [];
    default:
      return [];
  }
}

/** Code on one line, cut to show. */
const shown = (code: string): string => {
  const line = code.replaceAll(/\s+/g, " ").trim();
  return line.length <= maxBreakText
    ? line
    : `${line.slice(0, maxBreakText - 1)}…`;
};

type Candidate = Omit<PlantedBreak, "id">;

/** A changed file read for its breaks. */
interface ReadFile {
  /** Whether any line added has code that runs. */
  readonly code: boolean;
  readonly candidates: readonly Candidate[];
}

/**
 * Every break the rules can make in a file's added lines; undefined when
 * the file cannot be read as TypeScript or JavaScript.
 */
export function breaksIn(
  path: string,
  content: string,
  added: ReadonlySet<number>,
): ReadFile | undefined {
  const tree = treeOf(path, content);
  if (tree === undefined) {
    return undefined;
  }
  // Lines as Git counts them, which the patch's numbers are.
  const starts = [0];
  for (let at = content.indexOf("\n"); at !== -1;) {
    starts.push(at + 1);
    at = content.indexOf("\n", at + 1);
  }
  const lineAt = (offset: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((starts[middle] ?? Infinity) <= offset) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low + 1;
  };
  const linesOf = (start: number, end: number): number[] => {
    const first = lineAt(start);
    const last = lineAt(Math.max(start, end - 1));
    return Array.from(
      { length: last - first + 1 },
      (_, index) => first + index,
    );
  };
  const typescript = /\.[cm]?tsx?$/i.test(path);
  const candidates: Candidate[] = [];
  let code = false;
  const visit = (node: Node): void => {
    if (typeOnly(node)) {
      return;
    }
    const children = childrenOf(node);
    const outer = node.type === "File" || node.type === "Program";
    if (
      !code &&
      !outer &&
      !(
        node.type === "JSXText" &&
        content.slice(node.start, node.end).trim() === ""
      ) &&
      (children.length === 0
        ? // A leaf may be text over several lines.
          linesOf(node.start, node.end).some((line) => added.has(line))
        : added.has(lineAt(node.start)))
    ) {
      code = true;
    }
    for (const edit of editsOf(node, content, typescript)) {
      if (!linesOf(edit.start, edit.end).every((line) => added.has(line))) {
        continue;
      }
      const around = edit.around ?? edit;
      candidates.push({
        path,
        line: lineAt(edit.start),
        rule: edit.rule,
        before: shown(content.slice(around.start, around.end)),
        after: shown(
          content.slice(around.start, edit.start) +
            edit.replacement +
            content.slice(edit.end, around.end),
        ),
        start: edit.start,
        end: edit.end,
        replacement: edit.replacement,
      });
    }
    children.forEach(visit);
  };
  visit(tree);
  return { code, candidates };
}

/** The order a head commit gives: the same each time, and no other. */
const orderOf = (headSha: string, ...parts: readonly unknown[]): string =>
  createHash("sha256")
    .update([headSha, ...parts.map(String)].join("\0"))
    .digest("hex");

const byOrder = <Item>(
  items: readonly Item[],
  order: (item: Item) => string,
): Item[] =>
  items
    .map((item) => ({ item, at: order(item) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
    .map(({ item }) => item);

/**
 * At most `most` of the candidates (FR-416): a file at a time in turn, and
 * in each a line not chosen yet before another break of the same line.
 */
export function chosenBreaks(
  headSha: string,
  files: readonly {
    readonly path: string;
    readonly content: string;
    readonly candidates: readonly Candidate[];
  }[],
  most = maxPlantedBreaks,
): PlantedBreak[] {
  const queues = byOrder(files, ({ path }) => orderOf(headSha, path)).map(
    ({ path, content, candidates }) => {
      const seen = new Map<number, number>();
      const ordered = byOrder(candidates, ({ start, rule }) =>
        orderOf(headSha, path, start, rule),
      ).map((candidate) => {
        const turn = seen.get(candidate.line) ?? 0;
        seen.set(candidate.line, turn + 1);
        return { candidate, turn };
      });
      return {
        content,
        waiting: ordered
          .sort((a, b) => a.turn - b.turn)
          .map(({ candidate }) => candidate),
      };
    },
  );
  const chosen: PlantedBreak[] = [];
  while (
    chosen.length < most &&
    queues.some(({ waiting }) => waiting.length > 0)
  ) {
    for (const { content, waiting } of queues) {
      let next = waiting.shift();
      // One that no longer parses says nothing of the tests.
      while (
        next !== undefined &&
        treeOf(next.path, withBreak(content, next)) === undefined
      ) {
        next = waiting.shift();
      }
      if (next !== undefined && chosen.length < most) {
        chosen.push({ id: `B${String(chosen.length + 1)}`, ...next });
      }
    }
  }
  return chosen;
}

/** Whether a patch removes code that ran, rather than comments or types. */
const removesCode = (path: string, content: string, patch: string): boolean => {
  const before = beforePatch(content, patch);
  return (
    before.removed.size > 0 &&
    // One that cannot be read may have held anything.
    (breaksIn(path, before.content, before.removed)?.code ?? true)
  );
};

/**
 * The Planted Breaks of a pull request's changes, or why there are none
 * (FR-414 to FR-416, FR-420). `contentOf` reads a file at the head commit.
 */
export async function plantBreaks(input: {
  readonly headSha: string;
  readonly files: readonly PullRequestFile[];
  readonly contentOf: (path: string) => Promise<string | undefined>;
  /** What the repository's `.gitattributes` marks generated. */
  readonly generated?: (path: string) => boolean;
}): Promise<PlantedBreaks> {
  const languages = new Set<string>();
  const readable: {
    path: string;
    content: string;
    candidates: readonly Candidate[];
  }[] = [];
  /** Whether code changed that is not among `languages`. */
  let code = false;
  for (const file of input.files) {
    const kind = changedFileKind(file.path, input.generated);
    if (kind.kind === "left_out") {
      continue;
    }
    if (kind.kind === "other") {
      languages.add(kind.language);
      continue;
    }
    if (file.patch === null) {
      // A file only renamed has no patch, and changes no line.
      if ((file.additions ?? 1) + (file.deletions ?? 1) > 0) {
        languages.add("files too large for GitHub to show");
      }
      continue;
    }
    if (file.status === "removed") {
      code ||= removesCode(file.path, "", file.patch);
      continue;
    }
    const content = await input.contentOf(file.path);
    const read =
      content === undefined
        ? undefined
        : breaksIn(file.path, content, addedLines(file.patch));
    if (content === undefined || read === undefined) {
      languages.add("code that could not be read");
      continue;
    }
    code ||= read.code || removesCode(file.path, content, file.patch);
    if (read.candidates.length > 0) {
      readable.push({
        path: file.path,
        content,
        candidates: read.candidates,
      });
    }
  }
  const breaks = chosenBreaks(input.headSha, readable);
  if (breaks.length > 0) {
    return { outcome: "planted", breaks, languages: [...languages].sort() };
  }
  if (code) {
    return {
      outcome: "not_measured",
      reason: "the rules can break none of the changed lines",
      languages: [...languages].sort(),
    };
  }
  return languages.size === 0
    ? { outcome: "nothing_to_measure" }
    : {
        outcome: "not_measured",
        reason: [...languages].sort().join(", "),
        languages: [...languages].sort(),
      };
}
