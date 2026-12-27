import {
  compareVersions,
  parseVersion,
  type PublishedVersion,
  type Version,
} from "./versions.ts";
import { isPackageName } from "./manifests.ts";

// What npm's public registry and GitHub say of a package (Dependency
// Upkeep PRD, FR-651, FR-654). Only three hosts are ever asked, each
// written here: a package's own metadata chooses a repository's name on
// GitHub, checked first, and never an address. A redirect is not followed.
// Nothing of the Owner's goes with a request but the package's name.
// Everything answered is untrusted.

const registryHost = "https://registry.npmjs.org";
const releasesHost = "https://api.github.com";
const filesHost = "https://raw.githubusercontent.com";

/** The most of an answer that is read. */
const maxAnswerBytes = 64 * 1024 * 1024;
const maxNotesBytes = 4 * 1024 * 1024;
const requestTimeoutMs = 30_000;
/** The most release notes kept of one upgrade, before they are redacted. */
export const maxRawNotes = 20_000;

/** A package as npm's registry has it. */
export interface PackageFacts {
  readonly versions: readonly PublishedVersion[];
  /** Its repository on GitHub, `owner/name`, when it names one. */
  readonly repository: string | undefined;
  /** Its folder there, when it shares the repository. */
  readonly directory: string | undefined;
}

export interface PackageRegistry {
  /** Undefined when the public registry has no such package. */
  facts(name: string, signal: AbortSignal): Promise<PackageFacts | undefined>;
  /** The notes of the versions after `from`, up to `to`; empty for none. */
  notes(
    name: string,
    facts: PackageFacts,
    from: Version,
    to: Version,
    signal: AbortSignal,
  ): Promise<string>;
}

const objectOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** Reads an answer's body, up to a limit. */
async function bodyOf(response: Response, limit: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body ?? []) {
    const bytes = chunk as Uint8Array;
    length += bytes.byteLength;
    if (length > limit) {
      throw new Error("the answer is too long");
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** `owner/name` of a repository on github.com, checked part by part. */
export function gitHubRepository(url: string): string | undefined {
  const found =
    /^(?:(?:git\+)?(?:https?|ssh|git):\/\/(?:git@)?(?:www\.)?github\.com\/|git@github\.com:|github:)([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?(?:#.*)?$/.exec(
      url,
    );
  const [, owner, name] = found ?? [];
  return owner === undefined || name === undefined || /^\.+$/.test(name)
    ? undefined
    : `${owner}/${name}`;
}

/** A folder in a repository, when it is plainly one. */
const folderOf = (directory: string): string | undefined =>
  /^[A-Za-z0-9._@-]+(?:\/[A-Za-z0-9._@-]+)*$/.test(directory) &&
  !directory.split("/").some((part) => /^\.+$/.test(part))
    ? directory
    : undefined;

/** The version a release's tag is of, when it is one of `name`'s. */
export function versionOfTag(tag: string, name: string): Version | undefined {
  const at = tag.lastIndexOf("@");
  const prefix = at > 0 ? tag.slice(0, at) : "";
  const short = name.split("/").at(-1) ?? name;
  return prefix === "" || prefix === name || prefix === short
    ? parseVersion(at > 0 ? tag.slice(at + 1) : tag)
    : undefined;
}

/** The sections of a changelog on the versions after `from`, up to `to`. */
export function changelogSections(
  text: string,
  from: Version,
  to: Version,
): string {
  const kept: string[] = [];
  let length = 0;
  let within = false;
  let level = 0;
  for (const line of text.split(/\r?\n/)) {
    const heading = /^(#{1,4})\s+(.{0,200})/.exec(line);
    const named = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(
      heading?.[2] ?? "",
    )?.[1];
    const version = named === undefined ? undefined : parseVersion(named);
    if (version !== undefined) {
      within =
        compareVersions(version, from) > 0 && compareVersions(version, to) <= 0;
      level = heading?.[1]?.length ?? 0;
    } else if (heading !== null && (heading[1]?.length ?? 0) < level) {
      within = false;
    }
    if (within) {
      kept.push(line);
      length += line.length + 1;
      if (length > maxRawNotes) {
        break;
      }
    }
  }
  return kept.join("\n").slice(0, maxRawNotes).trim();
}

export function createPackageRegistry(
  options: { readonly fetch?: typeof globalThis.fetch } = {},
): PackageRegistry {
  const ask = async (
    url: string,
    limit: number,
    signal: AbortSignal,
  ): Promise<string | undefined> => {
    const response = await (options.fetch ?? globalThis.fetch)(url, {
      redirect: "error",
      credentials: "omit",
      headers: { "user-agent": "dependency-upkeep", accept: "*/*" },
      signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]),
    });
    if (response.status === 404) {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(
        `${new URL(url).host} answered ${String(response.status)}`,
      );
    }
    return bodyOf(response, limit);
  };

  return {
    async facts(name, signal) {
      if (!isPackageName(name)) {
        return undefined;
      }
      const body = await ask(
        `${registryHost}/${name.replace("/", "%2f")}`,
        maxAnswerBytes,
        signal,
      );
      if (body === undefined) {
        return undefined;
      }
      const answer = objectOf(JSON.parse(body));
      const times = objectOf(answer["time"]);
      const repository = answer["repository"];
      return {
        versions: Object.entries(objectOf(answer["versions"])).map(
          ([version, published]) => {
            const at = Date.parse(textOf(times[version]));
            const { deprecated } = objectOf(published);
            return {
              version,
              publishedAt: Number.isNaN(at) ? null : new Date(at),
              deprecated:
                deprecated !== undefined &&
                deprecated !== false &&
                deprecated !== "",
            };
          },
        ),
        repository: gitHubRepository(
          typeof repository === "string"
            ? repository
            : textOf(objectOf(repository)["url"]),
        ),
        directory: folderOf(textOf(objectOf(repository)["directory"])),
      };
    },
    async notes(name, { repository, directory }, from, to, signal) {
      if (repository === undefined) {
        return "";
      }
      // One that cannot be read is no reason to hold the upgrade up.
      const releases = await ask(
        `${releasesHost}/repos/${repository}/releases?per_page=100`,
        maxNotesBytes,
        signal,
      ).catch(() => undefined);
      signal.throwIfAborted();
      let listed: unknown;
      try {
        listed = JSON.parse(releases ?? "[]");
      } catch {
        listed = [];
      }
      const notes = (Array.isArray(listed) ? listed : [])
        .map(objectOf)
        .flatMap((release) => {
          const version = versionOfTag(textOf(release["tag_name"]), name);
          return version === undefined ||
            compareVersions(version, from) <= 0 ||
            compareVersions(version, to) > 0 ||
            textOf(release["body"]).trim() === ""
            ? []
            : [
                `${textOf(release["tag_name"])}\n${textOf(release["body"]).trim()}`,
              ];
        })
        .join("\n\n");
      if (notes !== "") {
        return notes.slice(0, maxRawNotes);
      }
      for (const folder of [directory, undefined].filter(
        (each, index) => index === 1 || each !== undefined,
      )) {
        const changelog = await ask(
          `${filesHost}/${repository}/HEAD/${folder === undefined ? "" : `${folder}/`}CHANGELOG.md`,
          maxNotesBytes,
          signal,
        ).catch(() => undefined);
        signal.throwIfAborted();
        const sections = changelogSections(changelog ?? "", from, to);
        if (sections !== "") {
          return sections;
        }
      }
      return "";
    },
  };
}
