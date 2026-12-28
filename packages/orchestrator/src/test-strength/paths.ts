import { isLockfile } from "../merge/owner-only-paths.ts";

// Which changed files hold code whose tests can be measured (Test Strength
// PRD, FR-414): never tests, generated files, configuration or prose.

/** Where tests, and what only they use, are kept. */
export const testPath =
  /(?:^|\/)(?:tests?|__tests__|__mocks__|__snapshots__|specs?|e2e|testdata|fixtures)\/|[._-](?:test|spec)s?\.[^/]+$|(?:^|\/)test_[^/]*\.py$|(?:^|\/)conftest\.py$|Tests?\.java$/;

/** Whether a file is a test, or only for tests. */
export const isTestPath = (path: string): boolean => testPath.test(path);

/** Files that set tools up: `vite.config.ts`, `.eslintrc.cjs`. */
const configPath =
  /(?:^|\/)[^/]+\.config\.[cm]?[jt]sx?$|(?:^|\/)\.[^/]+(?:\/|$)/;

/** Names a tool writes generated code under. */
const generatedPath =
  /(?:^|\/)(?:dist|build|vendor|node_modules|generated|__generated__)\/|[._-](?:generated|gen|min)\.[^/]+$/;

const breakable = /\.[cm]?[jt]sx?$/i;
const declarations = /\.d\.(?:[^./]+\.)?[cm]?ts$/i;

/** The other languages a changed file may be in, by its extension. */
const languages: Readonly<Record<string, string>> = {
  astro: "Astro",
  bash: "shell",
  c: "C",
  cc: "C++",
  clj: "Clojure",
  coffee: "CoffeeScript",
  cpp: "C++",
  cs: "C#",
  cxx: "C++",
  dart: "Dart",
  elm: "Elm",
  erl: "Erlang",
  ex: "Elixir",
  exs: "Elixir",
  fs: "F#",
  go: "Go",
  groovy: "Groovy",
  h: "C",
  hpp: "C++",
  hs: "Haskell",
  java: "Java",
  jl: "Julia",
  kt: "Kotlin",
  kts: "Kotlin",
  lua: "Lua",
  m: "Objective-C",
  ml: "OCaml",
  mm: "Objective-C",
  php: "PHP",
  pl: "Perl",
  ps1: "PowerShell",
  py: "Python",
  r: "R",
  rb: "Ruby",
  rs: "Rust",
  scala: "Scala",
  sh: "shell",
  sol: "Solidity",
  sql: "SQL",
  svelte: "Svelte",
  swift: "Swift",
  tf: "Terraform",
  vb: "Visual Basic",
  vue: "Vue",
  zig: "Zig",
};

export type ChangedFileKind =
  /** Code the rules can break. */
  | { readonly kind: "breakable" }
  /** Code in a language they cannot. */
  | { readonly kind: "other"; readonly language: string }
  /** Nothing to measure: a test, generated, configuration, types or prose. */
  | { readonly kind: "left_out" };

/** What a changed file is; `generated` says what the repository marks so. */
export function changedFileKind(
  path: string,
  generated: (path: string) => boolean = () => false,
): ChangedFileKind {
  if (
    isTestPath(path) ||
    configPath.test(path) ||
    generatedPath.test(path) ||
    declarations.test(path) ||
    isLockfile(path) ||
    generated(path)
  ) {
    return { kind: "left_out" };
  }
  if (breakable.test(path)) {
    return { kind: "breakable" };
  }
  const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
  const language = Object.hasOwn(languages, extension)
    ? languages[extension]
    : undefined;
  return language === undefined
    ? { kind: "left_out" }
    : { kind: "other", language };
}
