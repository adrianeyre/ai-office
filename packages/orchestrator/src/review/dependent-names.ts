import type { PullRequestFile } from "@ai-office/github";

// The names a pull request changes or removes (PRD FR-196), which its
// Dependent Code is searched for by (`dependent-code.ts`). They are found
// from the diff alone by fixed rules, never by asking a Model: functions,
// classes, types and constants declared on an added or removed line, and
// the one enclosing each changed line, when declared at the top level of a
// file or marked `export`, `pub` or `public`.
//
// The diff's two sides are read apart: the old one (its context and
// removed lines) and the new one (its context and added lines). What
// encloses a line is told by indentation, starting from the declaration
// Git names in the hunk's header: a declaration encloses the lines after
// it that are indented further, until one that is not. This reads no
// syntax, so a line of a multi-line string may be taken for code; the
// worst it does is search for a name too many, or one too few.

/** A name to search for. */
export interface ChangedName {
  readonly name: string;
  /** Whether a file that declared it no longer does. */
  readonly removed: boolean;
}

/** What one line declares. */
interface Declaration {
  /** Its name, unless the rules leave it out. */
  readonly name?: string;
  /** Opens a Go `const (` or `type (` group, whose members are top-level. */
  readonly group?: boolean;
}

/** One line, without its indentation. */
interface Line {
  readonly body: string;
  /** Whether it is at the top level of its file. */
  readonly top: boolean;
  /** Whether it is directly in a Go `const (` or `type (` group. */
  readonly grouped: boolean;
}

type Language = (line: Line) => Declaration | undefined;

const identifier = "[\\p{ID_Start}_$][\\p{ID_Continue}$]*";
const pattern = (source: string): RegExp => new RegExp(source, "u");

const scriptDeclaration = pattern(
  `^(export\\s+(?:default\\s+)?)?(?:declare\\s+)?(?:abstract\\s+)?(?:async\\s+)?(?:function\\b\\s*\\*?|class\\b|interface\\b|type\\b|(?:const\\s+)?enum\\b|const\\b)\\s*(${identifier})`,
);
const scriptMember = pattern(
  `^public\\s+((?:(?:static|override|async|abstract|get|set|readonly|declare)\\s+)*)\\*?(${identifier})\\s*(.?)`,
);

/** TypeScript and JavaScript. */
const script: Language = ({ body, top }) => {
  const declared = scriptDeclaration.exec(body);
  if (declared !== null) {
    const name = declared[2] ?? "";
    // `export default class extends Base` has no name.
    return (top || declared[1] !== undefined) &&
      name !== "extends" &&
      name !== "implements"
      ? { name }
      : {};
  }
  const member = scriptMember.exec(body);
  if (member === null) {
    return undefined;
  }
  const [, modifiers = "", name = "", next = ""] = member;
  const method = next === "(" || next === "<";
  return name !== "constructor" && (method || modifiers.includes("readonly"))
    ? { name }
    : {};
};

const pythonDeclaration = pattern(
  `^(?:(?:async\\s+)?def|class|type)\\s+(${identifier})`,
);
const pythonConstant = pattern(
  "^(\\p{Lu}[\\p{Lu}\\p{N}_]*)\\s*(?::[^=]*)?=(?!=)",
);

const python: Language = ({ body, top }) => {
  const name = (pythonDeclaration.exec(body) ??
    (top ? pythonConstant.exec(body) : null))?.[1];
  return name === undefined ? undefined : top ? { name } : {};
};

const goGroup = /^(?:const|type)\s*\($/;
const goDeclaration = pattern(
  `^(?:func\\s+(?:\\([^)]*\\)\\s*)?|type\\s+|const\\s+)(${identifier})`,
);
const goMember = pattern(`^(${identifier})`);

const go: Language = ({ body, top, grouped }) => {
  if (top && goGroup.test(body)) {
    return { group: true };
  }
  const name = (grouped ? goMember : goDeclaration).exec(body)?.[1];
  return name === undefined
    ? undefined
    : (top || grouped) && name !== "_"
      ? { name }
      : {};
};

const rustDeclaration = pattern(
  `^(pub(?:\\([^)]*\\))?\\s+)?(?:(?:default|const|async|unsafe|extern(?:\\s+"[^"]*")?)\\s+)*(?:fn|struct|enum|union|trait|type|static|const)\\s+(?:mut\\s+)?(${identifier})`,
);

const rust: Language = ({ body, top }) => {
  const declared = rustDeclaration.exec(body);
  if (declared === null) {
    return undefined;
  }
  const name = declared[2] ?? "";
  return (top || declared[1] !== undefined) && name !== "_" ? { name } : {};
};

const javaAnnotation = /^@(?!interface\b)[\w.]+(?:\([^()]*\))?\s+/;
const javaModifiers =
  /^(?:(?:public|protected|private|abstract|final|static|sealed|non-sealed|strictfp|synchronized|native|default|transient|volatile)\s+)*/;
const javaType = pattern(
  `^(?:class|interface|enum|record|@interface)\\s+(${identifier})`,
);
/** What a member is called: the last word before its `(` or `=`. */
const javaMember = /^([^(=;{]*)([(=])/;
const lastIdentifier = pattern(`(${identifier})\\s*$`);

const java: Language = ({ body, top }) => {
  let rest = body;
  for (
    let annotation = javaAnnotation.exec(rest);
    annotation !== null;
    annotation = javaAnnotation.exec(rest)
  ) {
    rest = rest.slice(annotation[0].length);
  }
  const modifiers = (javaModifiers.exec(rest)?.[0] ?? "").trim().split(/\s+/);
  const isPublic = modifiers.includes("public");
  rest = rest.replace(javaModifiers, "");
  const type = javaType.exec(rest)?.[1];
  if (type !== undefined) {
    return top || isPublic ? { name: type } : {};
  }
  const [, before = "", ends] = javaMember.exec(rest) ?? [];
  const name = lastIdentifier.exec(before)?.[1];
  // A method (or a constructor), or a constant.
  return isPublic &&
    name !== undefined &&
    (ends === "(" || modifiers.includes("final"))
    ? { name }
    : undefined;
};

const languages: Readonly<Record<string, Language>> = {
  ts: script,
  tsx: script,
  mts: script,
  cts: script,
  js: script,
  jsx: script,
  mjs: script,
  cjs: script,
  py: python,
  pyi: python,
  go,
  rs: rust,
  java,
};

/** The most of a line that is read: a declaration's name is near its start. */
const maxRead = 500;

/** The columns a line is indented by, a tab counting as four. */
const indentOf = (line: string): number =>
  (/^\s*/.exec(line)?.[0] ?? "").replaceAll("\t", "    ").length;

/** A line that goes on with the declaration above it: `): void {`, `{`. */
const continues = /^(?:\{|where\b|[)\]}>].*(?:[{([:=,]|=>)\s*$)/;
/** A line that ends what is above it: `}`, `});`. */
const closes = /^[)\]}>]/;

interface Scope {
  readonly indent: number;
  readonly name?: string;
  readonly group?: boolean;
}

/** One side of a file's diff, read line by line. */
class Side {
  readonly #language: Language;
  /** The declarations around the line read last, outermost first. */
  #scopes: Scope[] = [];

  constructor(language: Language) {
    this.#language = language;
  }

  /** Starts a hunk, in the declaration its header names (or none). */
  start(header: string): void {
    this.#scopes = [];
    this.read(header);
  }

  /** What `line` declares, and the innermost named declaration it is in. */
  read(line: string): { declared?: string; enclosing?: string } {
    const text = line.slice(0, maxRead).trimEnd();
    if (text === "") {
      return {};
    }
    const indent = indentOf(text);
    const body = text.trimStart();
    if (continues.test(body)) {
      this.#leave(indent + 1);
      return this.#enclosing();
    }
    if (closes.test(body)) {
      this.#leave(indent + 1);
      const within = this.#enclosing();
      this.#leave(indent);
      return within;
    }
    this.#leave(indent);
    const declaration = this.#language({
      body,
      top: indent === 0,
      grouped: this.#scopes.at(-1)?.group === true,
    });
    if (declaration === undefined) {
      return this.#enclosing();
    }
    this.#scopes.push({ indent, ...declaration });
    return {
      ...this.#enclosing(),
      ...(declaration.name === undefined ? {} : { declared: declaration.name }),
    };
  }

  /** Leaves every declaration indented by `indent` or more. */
  #leave(indent: number): void {
    while ((this.#scopes.at(-1)?.indent ?? -1) >= indent) {
      this.#scopes.pop();
    }
  }

  #enclosing(): { enclosing?: string } {
    const name = this.#scopes.findLast(
      (scope) => scope.name !== undefined,
    )?.name;
    return name === undefined ? {} : { enclosing: name };
  }
}

const hunkHeader = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@ ?(.*)$/;

/** The language `path` is read as, by its extension; none for any other. */
const languageOf = (path: string): Language | undefined => {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  return Object.hasOwn(languages, extension) ? languages[extension] : undefined;
};

/**
 * The names `files`' diffs change or remove, in the order the diffs have
 * them. TypeScript, JavaScript, Python, Go, Rust and Java are read; a file
 * in another language gives none.
 */
export function changedNames(
  files: readonly Pick<PullRequestFile, "path" | "patch">[],
): ChangedName[] {
  const names = new Map<string, boolean>();
  for (const { path, patch } of files) {
    const language = languageOf(path);
    if (language === undefined || patch === null) {
      continue;
    }
    const before = new Side(language);
    const after = new Side(language);
    const found = new Set<string>();
    /** Declared on a removed line, and on any line of the new version. */
    const dropped = new Set<string>();
    const kept = new Set<string>();
    const touched = (...touching: readonly (string | undefined)[]): void => {
      for (const name of touching) {
        if (name !== undefined) {
          found.add(name);
        }
      }
    };
    for (const line of patch.split("\n")) {
      const header = hunkHeader.exec(line);
      if (header !== null) {
        before.start(header[1] ?? "");
        after.start(header[1] ?? "");
        continue;
      }
      const text = line.slice(1);
      if (line.startsWith("\\")) {
        continue;
      }
      if (line.startsWith("-")) {
        const { declared, enclosing } = before.read(text);
        touched(declared, enclosing);
        if (declared !== undefined) {
          dropped.add(declared);
        }
      } else if (line.startsWith("+")) {
        const { declared, enclosing } = after.read(text);
        touched(declared, enclosing);
        if (declared !== undefined) {
          kept.add(declared);
        }
      } else {
        before.read(text);
        const { declared } = after.read(text);
        if (declared !== undefined) {
          kept.add(declared);
        }
      }
    }
    for (const name of found) {
      const removed = dropped.has(name) && !kept.has(name);
      names.set(name, removed || names.get(name) === true);
    }
  }
  return [...names].map(([name, removed]) => ({ name, removed }));
}
