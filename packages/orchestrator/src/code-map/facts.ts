// What the Code Map (Code Map PRD, FR-627; ADR 0036) holds of one file, as
// `parse.ts` reads it from the file's text alone, before anything is known
// of the others. It is kept by the file's content, so nothing in it may
// depend on where the file is, but for its dialect.

/**
 * Part of what a file's facts are kept under: raised whenever `parse.ts`
 * reads files differently, so that facts it read before are read again.
 */
export const factsVersion = 1;

/** How a file is parsed, from its extension. */
export type Dialect = "ts" | "tsx" | "dts" | "js" | "tsconfig" | "package";

/** Something a file declares that another file, or a reader, can name. */
export interface Declared {
  readonly name: string;
  readonly line: number;
  /**
   * `top`: at the file's top level. `member`: of a class, an interface or
   * a namespace, reached through a value whose type the map does not know.
   */
  readonly kind: "top" | "member";
  /** A hash of its text, which tells when it changed (FR-631). */
  readonly hash: string;
}

/**
 * Something taken from another module: `import { imported as local } from
 * "from"`. `imported` is `default`, `*` for the whole module, or a name.
 */
export interface Imported {
  readonly local: string;
  readonly imported: string;
  readonly from: string;
  readonly line: number;
  /** By `require`, which gives what `module.exports` is set to, itself. */
  readonly required?: true;
}

/** `export { local as name }`, or `export { imported as name } from "from"`. */
export interface Exported {
  /** `*` for `export * from "from"`. */
  readonly name: string;
  /** The top-level name it is in this file, unless it is from another. */
  readonly local?: string;
  readonly from?: string;
  /** What it is there: a name, `default`, or `*` for the whole module. */
  readonly imported?: string;
  readonly line: number;
}

/** A name's uses: each line it is on, once. */
export type Lines = Readonly<Record<string, readonly number[]>>;

/** What ties a file to others: read for every file of a commit. */
export interface FileLinks {
  /** Whether it is a module; the top level of one that is not is global. */
  readonly module: boolean;
  readonly declared: readonly Declared[];
  readonly imports: readonly Imported[];
  readonly exports: readonly Exported[];
}

/** Where a file uses names: read only for the files that may matter. */
export interface FileUses {
  /** Uses of what its top level declares or imports, by that local name. */
  readonly top: Lines;
  /** `object.name`, where `object` is a top-level name: `object.name`. */
  readonly through: Lines;
  /** `.name` on anything, whose type the map does not know. */
  readonly members: Lines;
  /** Names it uses and nothing in it declares. */
  readonly globals: Lines;
}

/** What `tsconfig.json` says of where modules are. */
export interface TsconfigFacts {
  readonly extends: readonly string[];
  readonly baseUrl?: string;
  readonly paths?: Readonly<Record<string, readonly string[]>>;
}

/** What `package.json` says of where its modules are. */
export interface PackageFacts {
  readonly name?: string;
  /** `source`, `types`, `module` and `main`, in that order. */
  readonly entries: readonly string[];
  /** By subpath (`.`, `./testing`, `./*`), its targets, best first. */
  readonly exports?: Readonly<Record<string, readonly string[]>>;
  readonly imports?: Readonly<Record<string, readonly string[]>>;
}

export interface FileFacts {
  readonly links: FileLinks;
  readonly uses: FileUses;
  readonly tsconfig?: TsconfigFacts;
  readonly package?: PackageFacts;
  /** Left out, as it is minified (FR-634): its links and uses are empty. */
  readonly minified?: true;
}

export const noFacts: FileFacts = {
  links: { module: false, declared: [], imports: [], exports: [] },
  uses: { top: {}, through: {}, members: {}, globals: {} },
};

/** `lines` of `name`, whatever it is called (`constructor` too). */
export const linesOf = (lines: Lines, name: string): readonly number[] =>
  Object.hasOwn(lines, name) ? (lines[name] ?? []) : [];

/** The dialect `path` is parsed in; none when the map leaves it to text. */
export function dialectOf(path: string): Dialect | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name === "package.json") {
    return "package";
  }
  if (/^[jt]sconfig(?:\..+)?\.json$/.test(name)) {
    return "tsconfig";
  }
  if (/\.d\.(?:.+\.)?[cm]?ts$/.test(name)) {
    return "dts";
  }
  return /\.[cm]?ts$/.test(name)
    ? "ts"
    : name.endsWith(".tsx")
      ? "tsx"
      : /\.(?:[cm]?js|jsx)$/.test(name)
        ? "js"
        : undefined;
}

/** Whether `path` is TypeScript or JavaScript. */
export const isScript = (path: string): boolean =>
  !["package", "tsconfig", undefined].includes(dialectOf(path));
