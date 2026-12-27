import { dialectOf, isScript, type FileFacts, type FileUses } from "./facts.ts";
import { blobTexts, treeOf, type TreeFile } from "./git.ts";
import {
  Graph,
  usesIn,
  type FileTies,
  type SymbolAt,
  type UseAt,
} from "./graph.ts";
import { createFileParser, ParseError, type FileParser } from "./parser.ts";
import {
  keyOf,
  type CodeMapStore,
  type FileKey,
  type MappedCommit,
  type MappedFile,
} from "./store.ts";

// The Code Map (its PRD, FR-627 to FR-634; ADR 0037): which file uses which
// symbol, for each commit mapped. A commit is mapped from a bare clone of
// it: its files are listed, those not parsed before are parsed in a thread
// that can be stopped, and what they hold is kept by their content. What
// uses a symbol is then worked out from what is kept, with no Model, no
// outside service and nothing of the repository's run.

/** A larger file is left out (FR-634). */
export const maxFileBytes = 1024 * 1024;
/** The most files of a commit that are mapped. */
export const maxMappedFiles = 20_000;
/** How many files are parsed before they are kept, so none is lost. */
const savedAtOnce = 200;

export interface MapRequest {
  readonly floorId: string;
  /** A bare clone that has `commit`. */
  readonly clone: string;
  readonly commit: string;
  readonly signal: AbortSignal;
}

/** What uses a symbol at a commit. */
export interface SymbolUses extends SymbolAt {
  readonly uses: readonly UseAt[];
  /** The default branch's mapped commit that last changed it (FR-631). */
  readonly lastChanged?: string;
}

export interface CodeMap {
  /** Maps a commit, unless it is; as the default branch's latest if so. */
  map(
    request: MapRequest,
    options?: { readonly isDefault?: boolean },
  ): Promise<MappedCommit>;
  /**
   * Maps the commit, then finds what uses each of `symbols` there. Rejects
   * when a file could not be parsed, saying which.
   */
  usesOf(
    request: MapRequest & { readonly symbols: readonly SymbolAt[] },
  ): Promise<{
    readonly symbols: readonly SymbolUses[];
    /** How many files the limits left out (FR-634). */
    readonly leftOut: number;
    /** The blob of each file that has a use. */
    readonly blobs: ReadonlyMap<string, string>;
  }>;
  /** The default branch's latest commit that was mapped. */
  latest(floorId: string): Promise<string | undefined>;
  /** Deletes what was mapped before `before`, but each Floor's latest. */
  deleteBefore(before: Date): Promise<number>;
}

export interface CodeMapOptions {
  readonly store: CodeMapStore;
  /** For tests. */
  readonly parser?: () => FileParser;
  readonly maxFiles?: number;
  readonly now?: () => Date;
}

const vendored = /(?:^|\/)node_modules\//;
const minifiedName = /[.-]min\.[cm]?js$/;

/** What of a commit is mapped, and how many files its limits leave out. */
function chosen(
  tree: readonly TreeFile[],
  maxFiles: number,
): { readonly files: MappedFile[]; readonly leftOut: number } {
  const files: MappedFile[] = [];
  let leftOut = 0;
  const settings: MappedFile[] = [];
  for (const { path, blob, size } of tree) {
    const dialect = dialectOf(path);
    if (dialect === undefined) {
      continue;
    }
    // `node_modules` is nobody's own code, so it is not worth a word.
    if (vendored.test(path)) {
      continue;
    }
    if (size > maxFileBytes || minifiedName.test(path)) {
      leftOut += 1;
    } else {
      (isScript(path) ? files : settings).push({ path, blob, dialect });
    }
  }
  // What says where modules are comes first: without it, less is found.
  const kept = [...settings, ...files].slice(0, maxFiles);
  return {
    files: kept,
    leftOut: leftOut + settings.length + files.length - kept.length,
  };
}

/** The declarations of a file, each name with all it is declared as. */
const declarations = (ties: FileTies | undefined): Map<string, string> => {
  const found = new Map<string, string>();
  for (const { name, hash } of ties?.links.declared ?? []) {
    found.set(name, `${found.get(name) ?? ""} ${hash}`);
  }
  return found;
};

export function createCodeMap(options: CodeMapOptions): CodeMap {
  const { store } = options;
  const now = options.now ?? (() => new Date());
  const maxFiles = options.maxFiles ?? maxMappedFiles;

  /** Parses the files not parsed before, keeping them as it goes. */
  const parseNew = async (
    { floorId, clone, signal }: MapRequest,
    files: readonly MappedFile[],
  ): Promise<void> => {
    const known = await store.known(floorId, files);
    const missing = [
      ...new Map(
        files
          .filter((file) => !known.has(keyOf(file)))
          .map((file) => [keyOf(file), file]),
      ).values(),
    ];
    if (missing.length === 0) {
      return;
    }
    const parser = options.parser?.() ?? createFileParser();
    let parsed: (FileKey & { facts: FileFacts })[] = [];
    const save = async (): Promise<void> => {
      const saving = parsed;
      parsed = [];
      await store.saveFiles(floorId, saving, now());
    };
    try {
      let index = 0;
      for await (const { text } of blobTexts(
        clone,
        missing.map(({ blob }) => blob),
        signal,
      )) {
        const file = missing[index];
        index += 1;
        if (file === undefined) {
          break;
        }
        const { path, blob, dialect } = file;
        const facts = await parser
          .parse(text, dialect, signal)
          .catch((error: unknown) => {
            throw error instanceof ParseError
              ? new ParseError(
                  error.problem,
                  `${path} could not be parsed: ${error.message}`,
                )
              : error;
          });
        parsed.push({ blob, dialect, facts });
        if (parsed.length >= savedAtOnce) {
          await save();
        }
      }
    } finally {
      // Kept however it ends, so that the next try has less to do.
      await save();
      await parser.close();
    }
  };

  /** Notes what the default branch's new commit changed (FR-631). */
  const noteChanges = async (
    floorId: string,
    before: MappedCommit,
    after: MappedCommit,
  ): Promise<void> => {
    const earlier = new Map(before.files.map((file) => [file.path, file]));
    const later = new Map(after.files.map((file) => [file.path, file]));
    const paths = [...new Set([...earlier.keys(), ...later.keys()])].filter(
      (path) =>
        isScript(path) && earlier.get(path)?.blob !== later.get(path)?.blob,
    );
    const ties = await store.ties(
      floorId,
      paths.flatMap((path) =>
        [earlier.get(path), later.get(path)].filter(
          (file) => file !== undefined,
        ),
      ),
    );
    const at = (file: MappedFile | undefined) =>
      declarations(file === undefined ? undefined : ties.get(keyOf(file)));
    const changed = paths.flatMap((path) => {
      const was = at(earlier.get(path));
      const is = at(later.get(path));
      return [...new Set([...was.keys(), ...is.keys()])]
        .filter((name) => was.get(name) !== is.get(name))
        .map((name) => ({ path, name }));
    });
    await store.saveChanges(floorId, changed, after.commit, now());
  };

  const map: CodeMap["map"] = async (request, { isDefault = false } = {}) => {
    const { floorId, clone, commit, signal } = request;
    signal.throwIfAborted();
    const existing = await store.commit(floorId, commit);
    if (existing !== undefined && !isDefault) {
      // Its files may have been read differently since.
      await parseNew(request, existing.files);
      return existing;
    }
    const mapped = existing ?? {
      commit,
      ...chosen(await treeOf(clone, commit, signal), maxFiles),
    };
    await parseNew(request, mapped.files);
    const before = isDefault ? await store.latest(floorId) : undefined;
    if (before !== undefined && before.commit !== commit) {
      await noteChanges(floorId, before, mapped);
    }
    await store.saveCommit(floorId, mapped, { isDefault, at: now() });
    return mapped;
  };

  return {
    map,
    async usesOf(request) {
      const { floorId, symbols, signal } = request;
      const { files, leftOut } = await map(request);
      const byPath = async (
        given: readonly MappedFile[],
      ): Promise<Map<string, FileTies>> => {
        const ties = await store.ties(floorId, given);
        return new Map(
          given.flatMap((file) => {
            const own = ties.get(keyOf(file));
            return own === undefined ? [] : [[file.path, own] as const];
          }),
        );
      };
      const ties = await byPath(files);
      signal.throwIfAborted();
      // Each symbol's file as the default branch has it: what one that has
      // gone was.
      const paths = new Set(symbols.map(({ path }) => path));
      const latest = await store.latest(floorId);
      const before = await byPath(
        latest?.files.filter(({ path }) => paths.has(path)) ?? [],
      );
      const graph = new Graph(ties, [...paths]);
      const plans = symbols.map((symbol) =>
        graph.planFor(symbol, before.get(symbol.path)),
      );
      const wanted = new Set(plans.flatMap((plan) => [...plan.wanted.keys()]));
      const named = plans.flatMap(({ byName, global }) =>
        [byName, global].filter((name) => name !== undefined),
      );
      const [some, naming] = await Promise.all([
        store.uses(
          floorId,
          files.filter(({ path }) => wanted.has(path)),
        ),
        store.usesNaming(
          floorId,
          files.filter(({ path }) => isScript(path)),
          [...new Set(named)],
        ),
      ]);
      signal.throwIfAborted();
      const uses = new Map<string, FileUses>();
      for (const file of files) {
        const own = naming.get(keyOf(file)) ?? some.get(keyOf(file));
        if (own !== undefined) {
          uses.set(file.path, own);
        }
      }
      const found = await Promise.all(
        symbols.map(async (symbol, index): Promise<SymbolUses> => {
          const plan = plans[index];
          const lastChanged = await store.lastChange(floorId, symbol);
          return {
            ...symbol,
            uses: plan === undefined ? [] : usesIn(plan, uses),
            ...(lastChanged === undefined ? {} : { lastChanged }),
          };
        }),
      );
      const used = new Set(
        found.flatMap((symbol) => symbol.uses.map(({ path }) => path)),
      );
      return {
        symbols: found,
        blobs: new Map(
          files.flatMap(({ path, blob }) =>
            used.has(path) ? [[path, blob] as const] : [],
          ),
        ),
        leftOut:
          leftOut +
          [...ties.values()].filter(({ minified }) => minified === true).length,
      };
    },
    latest: async (floorId) => (await store.latest(floorId))?.commit,
    deleteBefore: (before) => store.deleteBefore(before),
  };
}
