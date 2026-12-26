import type { RepositoryClient } from "@ai-office/github";
import { parse } from "yaml";

import { shellCommands } from "./shell.ts";

// Whether a repository releases itself from CI (Releases PRD, FR-316),
// read from its files at the commit to be released, in plain code: a
// semantic-release or release-please configuration, or a workflow that
// runs one of them, or makes a GitHub release other than when a tag is
// pushed. A second release beside those would confuse both, so none is
// proposed. A workflow that runs when a tag is pushed does not stop it.
//
// Workflows are read as YAML and their scripts as commands, so a comment
// or a message that names one of these tools is not taken for running it.
// What a workflow calls is followed as far as the repository's own files
// go: a reusable workflow, a composite action, a script of the root
// `package.json`, and a shell script.

/** What a repository's own CI does about releases. */
export interface CiReleases {
  /** The file that releases it, and what it does, in words. */
  readonly releasedBy?: { readonly file: string; readonly why: string };
  /** The workflows that run when `tag` is pushed, by path. */
  readonly onTag: readonly string[];
}

type Files = Pick<RepositoryClient, "getFileContent" | "listDirectory">;

const configurations: readonly {
  readonly pattern: RegExp;
  readonly tool: string;
}[] = [
  {
    pattern: /^\.releaserc(?:\.(?:json|ya?ml|[cm]?js|ts))?$/,
    tool: "semantic-release",
  },
  { pattern: /^release\.config\.(?:[cm]?js|ts)$/, tool: "semantic-release" },
  { pattern: /^release-please-config\.json$/, tool: "release-please" },
  { pattern: /^\.release-please-manifest\.json$/, tool: "release-please" },
  { pattern: /^\.github\/release-please\.ya?ml$/, tool: "release-please" },
];

const workflowsFolder = ".github/workflows";

/** Actions that make a GitHub release, by `owner/name`. */
const releaseActions = new Set([
  "actions/create-release",
  "elgohr/github-release-action",
  "goreleaser/goreleaser-action",
  "marvinpinto/action-automatic-releases",
  "ncipollo/release-action",
  "softprops/action-gh-release",
  "svenstaro/upload-release-action",
]);

type Mapping = Readonly<Record<string, unknown>>;
const mapping = (value: unknown): Mapping =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Mapping)
    : {};
const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? (value as unknown[]) : value == null ? [] : [value];
const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

const parsed = (read: () => unknown): Mapping => {
  try {
    return mapping(read());
  } catch {
    // GitHub cannot run a workflow it cannot read either.
    return {};
  }
};

/** What a step does that makes it a release, and which kind of one. */
interface Releasing {
  /**
   * `tool` is semantic-release or release-please, which choose the version
   * themselves; `release`, anything else that makes a GitHub release.
   */
  readonly kind: "tool" | "release";
  readonly why: string;
  /** Whether its conditions let it run for a tag only. */
  readonly tagOnly: boolean;
}

/** `if:`, read for the two conditions that matter here. */
function condition(value: unknown): "never" | "tag" | "any" {
  if (value === false) {
    return "never";
  }
  const text = textOf(value)
    .replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, "$1")
    .trim();
  if (text === "false") {
    return "never";
  }
  return /refs\/tags\/|ref_type\s*==\s*'tag'/.test(text) && !/\|\||!/.test(text)
    ? "tag"
    : "any";
}

/** Reads what the repository's workflows run, following its own files. */
function workflowReader(files: Files, sha: string) {
  const contents = new Map<string, Promise<string | undefined>>();
  const read = (path: string): Promise<string | undefined> => {
    let content = contents.get(path);
    if (content === undefined) {
      content = files.getFileContent(path, sha);
      contents.set(path, content);
    }
    return content;
  };

  const inScript = async (
    script: string,
    seen: ReadonlySet<string>,
  ): Promise<Omit<Releasing, "tagOnly">[]> => {
    const found: Omit<Releasing, "tagOnly">[] = [];
    for (const words of shellCommands(script)) {
      found.push(...(await inCommand(words, seen)));
    }
    return found;
  };

  const inCommand = async (
    words: readonly string[],
    seen: ReadonlySet<string>,
  ): Promise<Omit<Releasing, "tagOnly">[]> => {
    const command = programOf(words);
    const [program = "", ...rest] = command.words;
    if (
      (program === "semantic-release" || program === "release-please") &&
      !rest.some((each) =>
        ["--dry-run", "-d", "--version", "--help"].includes(each),
      )
    ) {
      return [{ kind: "tool", why: `runs ${program}` }];
    }
    if (makesRelease(program, rest)) {
      return [{ kind: "release", why: "makes a GitHub release" }];
    }
    // `npm run release`, `pnpm release`, and a script in the repository.
    let key: string | undefined;
    let content: string | undefined;
    if (command.script !== undefined) {
      key = `package.json ${command.script}`;
      if (!seen.has(key)) {
        const manifest = await read("package.json");
        content = textOf(
          mapping(
            parsed(() => JSON.parse(manifest ?? "{}") as unknown)["scripts"],
          )[command.script],
        );
      }
    } else if (["bash", "sh", "zsh"].includes(program)) {
      const flag = rest.findIndex((each) => /^-\w*c$/.test(each));
      const [path = ""] = rest.filter((each) => !each.startsWith("-"));
      if (flag !== -1) {
        content = rest[flag + 1];
      } else if (repositoryPath(path) !== undefined) {
        key = path;
      }
    } else if (/\.(?:ba|z)?sh$/.test(words[0] ?? "")) {
      key = words[0];
    }
    if (key !== undefined && content === undefined && !seen.has(key)) {
      const path = repositoryPath(key);
      content = path === undefined ? undefined : await read(path);
    }
    return content === undefined || content === ""
      ? []
      : inScript(content, key === undefined ? seen : new Set([...seen, key]));
  };

  const inSteps = async (
    steps: unknown,
    seen: ReadonlySet<string>,
    tagOnly: boolean,
  ): Promise<Releasing[]> => {
    const found: Releasing[] = [];
    for (const each of list(steps)) {
      const step = mapping(each);
      const when = condition(step["if"]);
      if (when === "never") {
        continue;
      }
      const forTag = tagOnly || when === "tag";
      const uses = textOf(step["uses"]);
      const inputs = mapping(step["with"]);
      const action = releasingAction(uses, inputs);
      if (action !== undefined) {
        found.push({ ...action, tagOnly: forTag });
      } else if (uses.startsWith("./") && !seen.has(uses)) {
        // A composite action of the repository's own.
        const folder = repositoryPath(uses) ?? "";
        const source =
          (await read(`${folder}/action.yml`)) ??
          (await read(`${folder}/action.yaml`));
        const { runs } = parsed(() => parse(source ?? "") as unknown);
        found.push(
          ...(await inSteps(
            mapping(runs)["steps"],
            new Set([...seen, uses]),
            forTag,
          )),
        );
      }
      found.push(
        ...(await inScript(textOf(step["run"]), seen)).map((releasing) => ({
          ...releasing,
          tagOnly: forTag,
        })),
      );
    }
    return found;
  };

  /** What a workflow's jobs release, those of the workflows it calls too. */
  const inWorkflow = async (
    path: string,
    seen: ReadonlySet<string> = new Set(),
    tagOnly = false,
  ): Promise<Releasing[]> => {
    const workflow = await load(path);
    const found: Releasing[] = [];
    for (const each of Object.values(mapping(workflow["jobs"]))) {
      const job = mapping(each);
      const when = condition(job["if"]);
      if (when === "never") {
        continue;
      }
      const forTag = tagOnly || when === "tag";
      const uses = textOf(job["uses"]);
      const called = uses.startsWith("./") ? repositoryPath(uses) : undefined;
      if (called !== undefined && !seen.has(called)) {
        found.push(
          ...(await inWorkflow(called, new Set([...seen, called]), forTag)),
        );
      }
      const action = releasingAction(uses, mapping(job["with"]));
      if (action !== undefined) {
        found.push({ ...action, tagOnly: forTag });
      }
      found.push(...(await inSteps(job["steps"], new Set(), forTag)));
    }
    return found;
  };

  const load = async (path: string): Promise<Mapping> => {
    const source = await read(path);
    return parsed(() => parse(source ?? "") as unknown);
  };
  return { read, load, inWorkflow };
}

/** `./scripts/release.sh` as a path in the repository, if it is one. */
function repositoryPath(path: string): string | undefined {
  const plain = path.replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
  return plain === "" || plain.startsWith("/") || /[$*?~]|\.\./.test(plain)
    ? undefined
    : plain;
}

/** The flags of `npx`, `pnpm` and their kin that take a value. */
const runnerValueFlags = new Set([
  "-p",
  "--package",
  "-w",
  "--workspace",
  "--filter",
  "-F",
  "-C",
  "--dir",
  "--prefix",
  "--cwd",
]);

/**
 * The program a command runs, past `npx`, `pnpm exec`, `yarn dlx` and
 * their kin; or the `package.json` script that `npm run`, `pnpm run` or
 * `yarn` runs.
 */
function programOf(words: readonly string[]): {
  readonly words: readonly string[];
  readonly script?: string;
} {
  const skipFlags = (from: readonly string[]): readonly string[] => {
    let index = 0;
    while (from[index]?.startsWith("-") === true) {
      index += runnerValueFlags.has(from[index] ?? "") ? 2 : 1;
    }
    return from.slice(index);
  };
  /** `semantic-release@24` and `./node_modules/.bin/semantic-release`. */
  const named = (from: readonly string[]): { words: readonly string[] } => {
    const [program = "", ...rest] = from;
    const name = program.split("/").at(-1) ?? "";
    return { words: [name.replace(/(?<=.)@.*$/, ""), ...rest] };
  };
  const [first = "", ...rest] = words;
  if (["npx", "bunx", "pnpx"].includes(first)) {
    return named(skipFlags(rest));
  }
  if (!["npm", "pnpm", "yarn", "bun"].includes(first)) {
    return named(words);
  }
  const [verb = "", ...after] = skipFlags(rest);
  if (["exec", "dlx", "x"].includes(verb)) {
    return named(skipFlags(after));
  }
  if (verb === "run" || verb === "run-script") {
    const [script] = skipFlags(after);
    return { words: [], ...(script === undefined ? {} : { script }) };
  }
  // `pnpm release` and `yarn release`: a script, or a program installed.
  return first === "npm" || verb === ""
    ? { words: [] }
    : { ...named([verb, ...after]), script: verb };
}

/** Whether a command makes a GitHub release: the CLI's, GoReleaser's or the API's. */
function makesRelease(program: string, rest: readonly string[]): boolean {
  switch (program) {
    case "gh": {
      const at = rest.findIndex((each) => each === "release" || each === "api");
      const after = rest.slice(at + 1);
      if (rest[at] === "release") {
        return after[0] === "create" || after[0] === "new";
      }
      return (
        rest[at] === "api" &&
        after.some((each) => /(?:^|\/)repos\/.+\/releases$/.test(each)) &&
        after.some((each) =>
          /^(?:-X?POST|--method=POST|POST|-[fF].*|--(?:raw-)?field.*|--input.*)$/i.test(
            each,
          ),
        )
      );
    }
    case "goreleaser":
      return (
        (rest[0] === undefined ||
          rest[0].startsWith("-") ||
          rest[0] === "release") &&
        !rest.some((each) => each === "--snapshot" || each === "--version")
      );
    case "lerna":
      return rest.some((each) => each.startsWith("--create-release"));
    case "curl":
      return (
        rest.some((each) =>
          /\/repos\/.+\/releases$/.test(each.replace(/[?#].*$/, "")),
        ) &&
        rest.some((each) =>
          /^(?:-XPOST|POST|-d.*|--data.*|--json.*)$/i.test(each),
        )
      );
    default:
      return false;
  }
}

/** What an action does, by its name, when it makes releases. */
function releasingAction(
  uses: string,
  inputs: Mapping,
): Omit<Releasing, "tagOnly"> | undefined {
  if (uses === "" || uses.startsWith("./")) {
    return undefined;
  }
  const name = (uses.split("@")[0] ?? "").toLowerCase();
  const tool = /(semantic-release|release-please)/.exec(name)?.[1];
  if (tool !== undefined) {
    const dry = inputs["dry_run"] ?? inputs["dry-run"];
    return dry === true || dry === "true"
      ? undefined
      : { kind: "tool", why: `runs ${tool}` };
  }
  const makes =
    releaseActions.has(name) ||
    // It publishes releases when it is given what to publish with.
    (name === "changesets/action" &&
      inputs["publish"] !== undefined &&
      String(inputs["createGithubReleases"]) !== "false") ||
    // It keeps a draft, which somebody publishes, unless told to publish.
    (name === "release-drafter/release-drafter" &&
      String(inputs["publish"]) === "true") ||
    (name === "actions/github-script" &&
      /\.createRelease\s*\(/.test(
        textOf(inputs["script"])
          .replaceAll(/\/\*[\s\S]*?\*\//g, "")
          .replaceAll(/(^|\s)\/\/[^\n]*/g, "$1"),
      ));
  return makes ? { kind: "release", why: "makes a GitHub release" } : undefined;
}

/** `on:`, as each event's settings. */
function eventsOf(on: unknown): ReadonlyMap<string, Mapping> {
  return new Map(
    typeof on === "object" && on !== null && !Array.isArray(on)
      ? Object.entries(on).map(([name, value]) => [name, mapping(value)])
      : list(on).map((name) => [textOf(name), {}]),
  );
}

/** Whether `tag` matches GitHub's `patterns`, the last that does deciding. */
function matches(patterns: unknown, tag: string): boolean {
  let matched = false;
  for (const each of list(patterns)) {
    const pattern = String(each);
    const negated = pattern.startsWith("!");
    const source = (negated ? pattern.slice(1) : pattern)
      .replaceAll(/[.^${}()|\\]/g, String.raw`\$&`)
      .replaceAll(/\*+/g, (stars) => (stars.length > 1 ? ".*" : "[^/]*"));
    let matching = false;
    try {
      matching = new RegExp(`^${source}$`).test(tag);
    } catch {
      // Not a pattern GitHub would take either.
    }
    if (matching) {
      matched = !negated;
    }
  }
  return matched;
}

/** Whether a workflow with these events runs when `tag` is pushed. */
function runsOnTag(events: ReadonlyMap<string, Mapping>, tag: string): boolean {
  if (events.has("create")) {
    return true;
  }
  const push = events.get("push");
  if (push === undefined) {
    return false;
  }
  if (push["tags"] !== undefined) {
    return matches(push["tags"], tag);
  }
  if (push["tags-ignore"] !== undefined) {
    return !matches(push["tags-ignore"], tag);
  }
  // A push workflow that names branches alone does not run for a tag.
  return (
    push["branches"] === undefined && push["branches-ignore"] === undefined
  );
}

/**
 * Whether it also runs other than when a tag is pushed. A tag's workflow
 * that can be started by hand too, to run it again, is still a tag's; one
 * that runs once a release is published is not what made it; and one only
 * called by others is read where it is called.
 */
function runsOtherwise(events: ReadonlyMap<string, Mapping>): boolean {
  const push = events.get("push");
  const forTags =
    push !== undefined &&
    (push["tags"] !== undefined || push["tags-ignore"] !== undefined);
  const branches =
    push !== undefined &&
    (!forTags ||
      push["branches"] !== undefined ||
      push["branches-ignore"] !== undefined);
  return (
    branches ||
    [...events.keys()].some(
      (name) =>
        !["push", "create", "release", "workflow_call"].includes(name) &&
        !(name === "workflow_dispatch" && forTags),
    )
  );
}

/** Reads whether the repository at `sha` releases itself, and what `tag` starts. */
export async function readCiReleases(
  files: Files,
  sha: string,
  tag: string,
): Promise<CiReleases> {
  const [top = [], github = [], workflows = []] = await Promise.all([
    files.listDirectory("", sha),
    files.listDirectory(".github", sha),
    files.listDirectory(workflowsFolder, sha),
  ]);
  for (const { path } of [...top, ...github]) {
    const configuration = configurations.find(({ pattern }) =>
      pattern.test(path),
    );
    if (configuration !== undefined) {
      return {
        releasedBy: { file: path, why: `configures ${configuration.tool}` },
        onTag: [],
      };
    }
  }
  const reader = workflowReader(files, sha);
  if (top.some(({ path }) => path === "package.json")) {
    const manifest = (await reader.read("package.json")) ?? "{}";
    const { release } = parsed(() => JSON.parse(manifest) as unknown);
    // semantic-release's settings may be kept in its `release` key.
    if (typeof release === "object" && release !== null) {
      return {
        releasedBy: {
          file: "package.json",
          why: "configures semantic-release",
        },
        onTag: [],
      };
    }
  }
  const onTag: string[] = [];
  for (const { path, type } of workflows) {
    if (type !== "file" || !/\.ya?ml$/i.test(path)) {
      continue;
    }
    const events = eventsOf((await reader.load(path))["on"]);
    const called = [...events.keys()].every((name) => name === "workflow_call");
    const releasing = called ? [] : await reader.inWorkflow(path);
    const releases = releasing.find(
      ({ kind, tagOnly }) =>
        kind === "tool" || (!tagOnly && runsOtherwise(events)),
    );
    if (releases !== undefined) {
      return { releasedBy: { file: path, why: releases.why }, onTag: [] };
    }
    if (runsOnTag(events, tag)) {
      onTag.push(path);
    }
  }
  return { onTag };
}
