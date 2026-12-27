import { posix } from "node:path";

import {
  isScript,
  type Exported,
  type FileFacts,
  type FileUses,
  type PackageFacts,
  linesOf,
  type TsconfigFacts,
} from "./facts.ts";

// How a commit's files are tied together (Code Map PRD, FR-527): which
// file each import means, followed through relative paths, `tsconfig`
// paths, workspace packages and re-exports, and so what uses a symbol. It
// works on facts alone and reads nothing.

/** What ties a file to others: its facts but for its uses. */
export type FileTies = Omit<FileFacts, "uses">;

/** A symbol, by the file that declares (or declared) it. */
export interface SymbolAt {
  readonly path: string;
  readonly name: string;
}

/** Somewhere a symbol is used. */
export interface UseAt {
  readonly path: string;
  readonly line: number;
  /** Only the name is known to match: the type it is of is not (§4). */
  readonly byName: boolean;
}

/** Lines to read from a file's uses, once it is known which files matter. */
type Wanted =
  | { readonly kind: "top"; readonly name: string }
  | { readonly kind: "through"; readonly name: string };

/** What the uses of a symbol were worked out to be, before reading them. */
export interface UsePlan {
  /** Lines already known: imports and re-exports of it by name. */
  readonly lines: readonly Omit<UseAt, "byName">[];
  /** What to read of which files. */
  readonly wanted: ReadonlyMap<string, readonly Wanted[]>;
  /** Names to look for in every file, on anything (`.name`). */
  readonly byName: string | undefined;
  /** A global to look for in every file, if it is one. */
  readonly global: string | undefined;
}

const extensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".d.ts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];
/** What a compiled file's extension may have been written as. */
const sources: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".d.ts", ".jsx"],
  ".jsx": [".tsx", ".d.ts"],
  ".mjs": [".mts", ".d.mts"],
  ".cjs": [".cts", ".d.cts"],
};

const joined = (directory: string, path: string): string => {
  const whole = posix.normalize(posix.join(directory, path));
  return whole === "." ? "" : whole.replace(/\/$/, "");
};
const directoryOf = (path: string): string => {
  const directory = posix.dirname(path);
  return directory === "." ? "" : directory;
};

/** `value` matched to a pattern with at most one `*`: what the star is. */
function starIn(pattern: string, value: string): string | undefined {
  const at = pattern.indexOf("*");
  if (at === -1) {
    return pattern === value ? "" : undefined;
  }
  const before = pattern.slice(0, at);
  const after = pattern.slice(at + 1);
  return value.length >= before.length + after.length &&
    value.startsWith(before) &&
    value.endsWith(after)
    ? value.slice(before.length, value.length - after.length)
    : undefined;
}

/** The targets of the closest pattern to `value`: the longest before `*`. */
function matching(
  patterns: Readonly<Record<string, readonly string[]>>,
  value: string,
): string[] {
  const best = Object.entries(patterns)
    .flatMap(([pattern, targets]) => {
      const star = starIn(pattern, value);
      return star === undefined ? [] : [{ pattern, targets, star }];
    })
    .sort(
      (a, b) =>
        Number(a.pattern.includes("*")) - Number(b.pattern.includes("*")) ||
        b.pattern.indexOf("*") - a.pattern.indexOf("*"),
    )[0];
  return (best?.targets ?? []).map((target) =>
    target.replace("*", () => best?.star ?? ""),
  );
}

/** Where a workspace package's built file may have been written from. */
const written = (target: string): string[] => {
  const path = target.replace(/^\.\//, "");
  const built = /^(?:dist|build|lib|out|esm|cjs)\/(?:(?:esm|cjs|types)\/)?/;
  return built.test(path) ? [path, path.replace(built, "src/")] : [path];
};

type Edge =
  | {
      readonly kind: "import";
      readonly path: string;
      readonly local: string;
      readonly imported: string;
      readonly line: number;
      readonly required: boolean;
    }
  | { readonly kind: "export"; readonly path: string; readonly as: Exported };

/** The longest chain of `extends`, or of re-exports, that is followed. */
const maxChain = 20;

export class Graph {
  readonly #files: ReadonlyMap<string, FileTies>;
  /** Paths an import may mean: the commit's, and those just deleted. */
  readonly #paths: ReadonlySet<string>;
  readonly #packages = new Map<string, string>();
  readonly #aliases = new Map<
    string,
    { base: string | undefined; from: string; paths: TsconfigFacts["paths"] }
  >();
  readonly #importers = new Map<string, Edge[]>();

  /** `deleted`: files gone from the commit that others may still import. */
  constructor(
    files: ReadonlyMap<string, FileTies>,
    deleted: readonly string[] = [],
  ) {
    this.#files = files;
    this.#paths = new Set([...files.keys(), ...deleted].filter(isScript));
    for (const [path, facts] of files) {
      if (facts.package?.name !== undefined) {
        this.#packages.set(facts.package.name, directoryOf(path));
      }
    }
    for (const [path, { links }] of files) {
      const add = (from: string, edge: Edge): void => {
        const target = this.moduleOf(path, from);
        if (target !== undefined) {
          const edges = this.#importers.get(target);
          if (edges === undefined) {
            this.#importers.set(target, [edge]);
          } else {
            edges.push(edge);
          }
        }
      };
      for (const { from, required, ...rest } of links.imports) {
        add(from, {
          kind: "import",
          path,
          ...rest,
          required: required === true,
        });
      }
      for (const exported of links.exports) {
        if (exported.from !== undefined) {
          add(exported.from, { kind: "export", path, as: exported });
        }
      }
    }
  }

  /** The file `path` names, with or without its extension. */
  #file(path: string): string | undefined {
    if (path.startsWith("..")) {
      return undefined;
    }
    if (this.#paths.has(path)) {
      return path;
    }
    const extension = posix.extname(path);
    const stem = path.slice(0, path.length - extension.length);
    const index = path === "" ? "index" : `${path}/index`;
    return [
      ...(sources[extension] ?? []).map((each) => `${stem}${each}`),
      ...extensions.map((each) => `${path}${each}`),
      ...extensions.map((each) => `${index}${each}`),
    ].find((each) => this.#paths.has(each));
  }

  #firstFile(paths: readonly string[]): string | undefined {
    for (const path of paths) {
      const file = this.#file(path);
      if (file !== undefined) {
        return file;
      }
    }
    return undefined;
  }

  /** A `tsconfig`'s options, with those of what it extends beneath them. */
  #options(path: string, depth = 0): { base?: string; paths?: AliasPaths } {
    const config = this.#files.get(path)?.tsconfig;
    if (config === undefined || depth > maxChain) {
      return {};
    }
    const directory = directoryOf(path);
    let options: { base?: string; paths?: AliasPaths } = {};
    for (const given of config.extends) {
      if (given.startsWith(".")) {
        const at = joined(directory, given);
        const found = [at, `${at}.json`, `${at}/tsconfig.json`].find((each) =>
          this.#files.has(each),
        );
        options = {
          ...options,
          ...(found === undefined ? {} : this.#options(found, depth + 1)),
        };
      }
    }
    return {
      ...options,
      ...(config.baseUrl === undefined
        ? {}
        : { base: joined(directory, config.baseUrl) }),
      ...(config.paths === undefined
        ? {}
        : { paths: { from: directory, patterns: config.paths } }),
    };
  }

  /** The aliases that apply in `directory`: its nearest `tsconfig`'s. */
  #aliasesIn(directory: string): {
    readonly base: string | undefined;
    readonly from: string;
    readonly paths: TsconfigFacts["paths"];
  } {
    const known = this.#aliases.get(directory);
    if (known !== undefined) {
      return known;
    }
    const at = (name: string): string =>
      directory === "" ? name : `${directory}/${name}`;
    const own = ["tsconfig.json", "jsconfig.json"]
      .map(at)
      .find((each) => this.#files.has(each));
    let found;
    if (own === undefined) {
      found =
        directory === ""
          ? { base: undefined, from: "", paths: undefined }
          : this.#aliasesIn(directoryOf(directory));
    } else {
      // One that only refers to others, such as `tsconfig.app.json`.
      const options = [own, at("tsconfig.app.json"), at("tsconfig.base.json")]
        .map((each) => this.#options(each))
        .find(({ base, paths }) => base !== undefined || paths !== undefined);
      found = {
        base: options?.base,
        from: options?.base ?? options?.paths?.from ?? "",
        paths: options?.paths?.patterns,
      };
    }
    this.#aliases.set(directory, found);
    return found;
  }

  /** The file a package's `subpath` (`.`, `./testing`) means. */
  #packageFile(name: string, subpath: string): string | undefined {
    const directory = this.#packages.get(name);
    if (directory === undefined) {
      return undefined;
    }
    const manifest: PackageFacts | undefined = this.#files.get(
      directory === "" ? "package.json" : `${directory}/package.json`,
    )?.package;
    const targets = [
      ...(manifest?.exports === undefined
        ? []
        : matching(manifest.exports, subpath)),
      ...(subpath === "."
        ? [...(manifest?.entries ?? []), "src/index", "index"]
        : [subpath, `src/${subpath.slice(2)}`]),
    ];
    return this.#firstFile(
      targets.flatMap(written).map((target) => joined(directory, target)),
    );
  }

  /** The file `specifier` means in the file at `path`; none if outside. */
  moduleOf(path: string, specifier: string): string | undefined {
    const directory = directoryOf(path);
    if (/^\.{1,2}(?:\/|$)/.test(specifier)) {
      return this.#file(joined(directory, specifier));
    }
    const { base, from, paths } = this.#aliasesIn(directory);
    const aliased = this.#firstFile(
      matching(paths ?? {}, specifier).map((target) => joined(from, target)),
    );
    if (aliased !== undefined) {
      return aliased;
    }
    if (specifier.startsWith("#")) {
      for (let at = directory; ; at = directoryOf(at)) {
        const manifest = this.#files.get(
          at === "" ? "package.json" : `${at}/package.json`,
        )?.package;
        if (manifest !== undefined) {
          return this.#firstFile(
            matching(manifest.imports ?? {}, specifier)
              .flatMap(written)
              .map((target) => joined(at, target)),
          );
        }
        if (at === "") {
          return undefined;
        }
      }
    }
    const parts = specifier.split("/");
    const name = parts.splice(0, specifier.startsWith("@") ? 2 : 1).join("/");
    return (
      this.#packageFile(name, [".", ...parts].join("/")) ??
      (base === undefined ? undefined : this.#file(joined(base, specifier)))
    );
  }

  /** The names `path` exports its own `local` as. */
  #exportedAs(
    path: string,
    local: string,
    before: FileTies | undefined,
  ): string[] {
    const now = this.#files.get(path)?.links.exports ?? [];
    const as = (exports: readonly Exported[]) =>
      exports.flatMap((each) =>
        each.from === undefined && each.local === local ? [each.name] : [],
      );
    const names = [...as(now), ...as(before?.links.exports ?? [])];
    // One that has gone, of which nothing is known, was called what it is.
    return names.length === 0 && !this.#declares(path, local)
      ? [local]
      : [...new Set(names)];
  }

  #declares(path: string, name: string): boolean {
    return (
      this.#files
        .get(path)
        ?.links.declared.some((each) => each.name === name) === true
    );
  }

  /**
   * What to read to know what uses `symbol`. `before` is its file as it was
   * before the change, if that is known: it tells what a symbol that has
   * gone was.
   */
  planFor({ path, name }: SymbolAt, before?: FileTies): UsePlan {
    const kinds = new Set(
      [this.#files.get(path), before].flatMap((facts) =>
        (facts?.links.declared ?? [])
          .filter((each) => each.name === name)
          .map(({ kind }) => kind),
      ),
    );
    const lines: Omit<UseAt, "byName">[] = [];
    const wanted = new Map<string, Wanted[]>();
    const want = (at: string, more: Wanted): void => {
      wanted.set(at, [...(wanted.get(at) ?? []), more]);
    };
    if (kinds.has("member") && !kinds.has("top")) {
      return { lines, wanted, byName: name, global: name };
    }
    want(path, { kind: "top", name });
    const isModule = (this.#files.get(path) ?? before)?.links.module ?? true;

    // From the file out: each way another file can come by the symbol.
    interface Exposed {
      readonly path: string;
      readonly name: string;
      /** Within the namespace `name`, its member. */
      readonly member?: string;
      readonly depth: number;
    }
    const queue: Exposed[] = [];
    const seen = new Set<string>();
    const expose = (exposed: Exposed): void => {
      const key = JSON.stringify([exposed.path, exposed.name, exposed.member]);
      if (!seen.has(key) && exposed.depth <= maxChain) {
        seen.add(key);
        queue.push(exposed);
      }
    };
    for (const as of this.#exportedAs(path, name, before)) {
      expose({ path, name: as, depth: 0 });
    }
    /** `local` of the file at `at` is the symbol, or a namespace with it. */
    const passedOn = (
      at: string,
      local: string,
      depth: number,
      member?: string,
    ): void => {
      for (const each of this.#files.get(at)?.links.exports ?? []) {
        if (each.from === undefined && each.local === local) {
          expose({
            path: at,
            name: each.name,
            depth: depth + 1,
            ...(member === undefined ? {} : { member }),
          });
        }
      }
    };
    for (const from of queue) {
      const { member, depth } = from;
      const theirs = this.#files.get(from.path)?.links.exports ?? [];
      const hasDefault = theirs.some((each) => each.name === "default");
      for (const edge of this.#importers.get(from.path) ?? []) {
        if (edge.kind === "import") {
          const { path: at, local, imported, line, required } = edge;
          if (imported === from.name) {
            if (member === undefined) {
              lines.push({ path: at, line });
              if (local !== "") {
                want(at, { kind: "top", name: local });
                passedOn(at, local, depth);
              }
            } else if (local !== "") {
              want(at, { kind: "through", name: `${local}.${member}` });
              passedOn(at, local, depth, member);
            }
          } else if (local !== "" && member === undefined) {
            if (imported === "*" && required && from.name === "default") {
              // `const it = require("./it")`, of `module.exports = it`.
              lines.push({ path: at, line });
              want(at, { kind: "top", name: local });
            } else if (
              imported === "*" ||
              // `import it from "./it"`, whose names `it` has.
              (imported === "default" && !hasDefault)
            ) {
              want(at, { kind: "through", name: `${local}.${from.name}` });
              passedOn(at, local, depth, from.name);
            }
          }
          continue;
        }
        const { path: at, as } = edge;
        if (as.name === "*") {
          const own = this.#files.get(at)?.links.exports ?? [];
          if (
            from.name !== "default" &&
            !own.some((each) => each.name === from.name)
          ) {
            expose({ ...from, path: at, depth: depth + 1 });
          }
        } else if (as.imported === "*") {
          if (member === undefined) {
            expose({
              path: at,
              name: as.name,
              member: from.name,
              depth: depth + 1,
            });
          }
        } else if (as.imported === from.name) {
          if (member === undefined) {
            lines.push({ path: at, line: as.line });
          }
          expose({ ...from, path: at, name: as.name, depth: depth + 1 });
        }
      }
    }
    return {
      lines,
      wanted,
      byName: undefined,
      global: isModule ? undefined : name,
    };
  }
}

interface AliasPaths {
  /** The directory of the `tsconfig` that has them. */
  readonly from: string;
  readonly patterns: Readonly<Record<string, readonly string[]>>;
}

/** The uses a plan comes to, given the uses of the files it asks for. */
export function usesIn(
  plan: UsePlan,
  uses: ReadonlyMap<string, FileUses>,
): UseAt[] {
  const found = new Map<string, UseAt>();
  const add = (path: string, line: number, byName: boolean): void => {
    const key = `${path}\0${String(line)}`;
    if (found.get(key)?.byName !== false) {
      found.set(key, { path, line, byName });
    }
  };
  for (const { path, line } of plan.lines) {
    add(path, line, false);
  }
  for (const [path, wanted] of plan.wanted) {
    const file = uses.get(path);
    for (const { kind, name } of file === undefined ? [] : wanted) {
      for (const line of file === undefined ? [] : linesOf(file[kind], name)) {
        add(path, line, false);
      }
    }
  }
  if (plan.byName !== undefined || plan.global !== undefined) {
    for (const [path, file] of uses) {
      if (plan.byName !== undefined) {
        for (const line of linesOf(file.members, plan.byName)) {
          add(path, line, true);
        }
      }
      if (plan.global !== undefined) {
        for (const line of linesOf(file.globals, plan.global)) {
          add(path, line, plan.byName !== undefined);
        }
      }
    }
  }
  return [...found.values()];
}
