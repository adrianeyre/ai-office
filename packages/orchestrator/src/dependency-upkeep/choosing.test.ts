import { describe, expect, it } from "vitest";

import { weekOf } from "./dependency-upkeep.ts";
import {
  isPackageName,
  manifestsAmong,
  privateRegistries,
  readDependencies,
} from "./manifests.ts";
import {
  changelogSections,
  createPackageRegistry,
  gitHubRepository,
  versionOfTag,
} from "./registry.ts";
import {
  chooseVersions,
  compareVersions,
  parseVersion,
  rangeStart,
  type PublishedVersion,
  type Version,
} from "./versions.ts";

// Choosing a week's upgrades (Dependency Upkeep PRD, FR-551 to FR-554):
// the version, by its age, major, pre-release and deprecation; the
// packages of a repository; and what npm and GitHub are asked.

const now = new Date("2026-12-28T09:00:00Z");
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
const at = (text: string): Version => {
  const version = parseVersion(text);
  if (version === undefined) {
    throw new Error(`${text} is no version.`);
  }
  return version;
};
const published = (
  version: string,
  days: number | null = 30,
  deprecated = false,
): PublishedVersion => ({
  version,
  publishedAt: days === null ? null : daysAgo(days),
  deprecated,
});

describe("the version", () => {
  it("is the newest minor or patch one at least 7 days old", () => {
    expect(
      chooseVersions(
        at("1.2.0"),
        [
          published("1.2.1"),
          published("1.10.0", 7),
          published("1.9.0"),
          published("1.11.0", 6.9),
        ],
        now,
      ),
    ).toEqual({ to: "1.10.0", major: undefined, fix: undefined });
  });

  it("is never deprecated, a pre-release, of no known date, older, or the same", () => {
    expect(
      chooseVersions(
        at("1.2.0"),
        [
          published("1.3.0", 30, true),
          published("1.4.0-beta.1"),
          published("1.5.0", null),
          published("1.1.9"),
          published("1.2.0"),
          published("nonsense"),
        ],
        now,
      ),
    ).toEqual({ to: undefined, major: undefined, fix: undefined });
  });

  it("lists the newest major version apart, and below 1.0 a minor one is major", () => {
    expect(
      chooseVersions(
        at("1.2.0"),
        [published("1.3.0"), published("2.0.0"), published("3.1.0")],
        now,
      ),
    ).toMatchObject({ to: "1.3.0", major: "3.1.0" });
    expect(
      chooseVersions(
        at("0.4.1"),
        [published("0.4.9"), published("0.5.0")],
        now,
      ),
    ).toMatchObject({ to: "0.4.9", major: "0.5.0" });
  });

  it("says whether a Security Alert's fix is in it, too new, or in a major one", () => {
    const fixes = (versions: PublishedVersion[]) =>
      chooseVersions(at("1.2.0"), versions, now, at("1.3.0")).fix;
    expect(fixes([published("1.3.1")])).toBe("in_time");
    expect(fixes([published("1.2.9"), published("1.3.0", 1)])).toBe("too_new");
    expect(fixes([published("1.2.9"), published("2.0.0")])).toBe("major");
  });

  it("orders versions as Semantic Versioning does", () => {
    const sorted = [
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
      "1.0.10",
      "1.2.0",
    ];
    expect(
      [...sorted]
        .reverse()
        .map(at)
        .sort(compareVersions)
        .map(({ major, minor, patch, pre }) =>
          [`${String(major)}.${String(minor)}.${String(patch)}`, pre]
            .filter((part) => part !== "")
            .join("-"),
        ),
    ).toEqual(sorted);
  });

  it("reads the version a range starts from, when it names one", () => {
    expect(["^1.2.3", "~1.2.3", ">=1.2.3", "1.2.3"].map(rangeStart)).toEqual(
      Array.from({ length: 4 }, () => at("1.2.3")),
    );
    expect(
      ["*", "1.x", "latest", ">=1 <2", "^1 || ^2"].map(rangeStart),
    ).toEqual(Array.from({ length: 5 }, () => undefined));
  });
});

describe("a repository's packages", () => {
  it("come from every package.json but those in node_modules", () => {
    expect(
      manifestsAmong([
        "packages/a/package.json",
        "package.json",
        "node_modules/x/package.json",
        "package.json.md",
      ]),
    ).toEqual(["package.json", "packages/a/package.json"]);
  });

  it("are read once each, from the lowest version, with those it cannot upgrade left out", () => {
    const read = readDependencies(
      [
        {
          path: "package.json",
          text: JSON.stringify({
            name: "shop",
            dependencies: {
              lodash: "^4.17.1",
              "@shop/cart": "workspace:*",
              react: "catalog:",
              forked: "github:someone/forked",
              any: "*",
              "@acme/ui": "^1.0.0",
              "../../etc": "^1.0.0",
            },
          }),
        },
        {
          path: "packages/cart/package.json",
          text: JSON.stringify({
            name: "@shop/cart",
            dependencies: { lodash: "~4.16.0" },
            devDependencies: { vitest: "5.0.0" },
          }),
        },
        { path: "broken/package.json", text: "{" },
      ],
      privateRegistries("@acme:registry=https://npm.acme.example/\n"),
    );
    expect(read.dependencies).toEqual([
      {
        name: "lodash",
        from: "4.16.0",
        manifests: ["package.json", "packages/cart/package.json"],
      },
      {
        name: "vitest",
        from: "5.0.0",
        manifests: ["packages/cart/package.json"],
      },
    ]);
    expect(read.leftOut).toEqual([
      {
        name: "@acme/ui",
        reason: "the repository gets it from a registry of its own",
      },
      {
        name: "any",
        reason: "its range in package.json names no one version to start from",
      },
      {
        name: "forked",
        reason: "it does not come from npm's registry under its own name",
      },
      {
        name: "react",
        reason:
          "its version is set in a pnpm catalog, which AI Office does not read yet",
      },
    ]);
  });

  it("are all private when the repository's registry is not npm's", () => {
    expect(
      privateRegistries('registry="https://npm.acme.example/"')("lodash"),
    ).toBe(true);
    expect(
      privateRegistries("registry=https://registry.npmjs.org/")("lodash"),
    ).toBe(false);
  });

  it("have npm's names", () => {
    expect(["lodash", "@types/node", "JSONStream"].map(isPackageName)).toEqual([
      true,
      true,
      true,
    ]);
    expect(
      ["../x", "a/b", "@a/b/c", "x?y", "a b", "", ".hidden"].map(isPackageName),
    ).toEqual(Array.from({ length: 7 }, () => false));
  });
});

describe("the week", () => {
  it("is known by its Monday in the Office's time zone", () => {
    expect(weekOf(new Date("2026-12-27T12:00:00Z"), "UTC")).toBe("2026-12-21");
    expect(weekOf(new Date("2026-12-28T00:30:00Z"), "UTC")).toBe("2026-12-28");
    // Still Sunday there.
    expect(weekOf(new Date("2026-12-28T00:30:00Z"), "America/New_York")).toBe(
      "2026-12-21",
    );
  });
});

describe("npm's registry and GitHub", () => {
  const answering = (answers: Readonly<Record<string, unknown>>) => {
    const asked: { url: string; init: RequestInit | undefined }[] = [];
    const registry = createPackageRegistry({
      fetch: (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        asked.push({ url, init });
        const answer = answers[url];
        return Promise.resolve(
          answer === undefined
            ? new Response("", { status: 404 })
            : new Response(
                typeof answer === "string" ? answer : JSON.stringify(answer),
              ),
        );
      },
    });
    return { registry, asked };
  };
  const signal = new AbortController().signal;

  it("gives a package's versions, and its notes from its GitHub releases", async () => {
    const { registry, asked } = answering({
      "https://registry.npmjs.org/@shop%2fui": {
        versions: { "1.0.0": {}, "1.1.0": { deprecated: "Broken." } },
        time: { "1.0.0": "2026-01-01T00:00:00Z" },
        repository: { url: "git+https://github.com/shop/ui.git" },
      },
      "https://api.github.com/repos/shop/ui/releases?per_page=100": [
        { tag_name: "v1.1.0", body: "Adds dark mode." },
        { tag_name: "@shop/ui@1.0.1", body: "A fix." },
        { tag_name: "other@1.0.1", body: "Another package's." },
        { tag_name: "v1.0.0", body: "The first." },
        { tag_name: "v2.0.0", body: "Too far." },
      ],
    });
    const facts = await registry.facts("@shop/ui", signal);
    expect(facts).toEqual({
      versions: [
        {
          version: "1.0.0",
          publishedAt: new Date("2026-01-01T00:00:00Z"),
          deprecated: false,
        },
        { version: "1.1.0", publishedAt: null, deprecated: true },
      ],
      repository: "shop/ui",
      directory: undefined,
    });
    if (facts === undefined) {
      return;
    }
    expect(
      await registry.notes("@shop/ui", facts, at("1.0.0"), at("1.1.0"), signal),
    ).toBe("v1.1.0\nAdds dark mode.\n\n@shop/ui@1.0.1\nA fix.");
    // Nothing goes with a request but what it is for, and none is sent on.
    for (const { init } of asked) {
      expect(init).toMatchObject({
        redirect: "error",
        credentials: "omit",
        headers: { "user-agent": "dependency-upkeep", accept: "*/*" },
      });
    }
  });

  it("reads the changelog when there are no releases, and does without notes when neither is there", async () => {
    const changelog = [
      "# Changelog",
      "## [1.2.0] - 2026-02-01",
      "- New.",
      "## 1.1.0",
      "### Fixed",
      "- Old.",
      "## 1.0.0",
      "- First.",
    ].join("\n");
    const facts = {
      versions: [],
      repository: "shop/ui",
      directory: "packages/ui",
    };
    const { registry } = answering({
      "https://raw.githubusercontent.com/shop/ui/HEAD/packages/ui/CHANGELOG.md":
        changelog,
    });
    expect(
      await registry.notes("ui", facts, at("1.0.0"), at("1.1.0"), signal),
    ).toBe("## 1.1.0\n### Fixed\n- Old.");
    expect(changelogSections(changelog, at("1.1.0"), at("9.0.0"))).toBe(
      "## [1.2.0] - 2026-02-01\n- New.",
    );
    expect(
      await answering({}).registry.notes(
        "ui",
        facts,
        at("1.0.0"),
        at("1.1.0"),
        signal,
      ),
    ).toBe("");
    expect(await answering({}).registry.facts("ui", signal)).toBeUndefined();
  });

  it("asks only the three addresses, whatever a package says of itself", async () => {
    expect(
      [
        "https://github.com.evil.example/a/b",
        "https://evil.example/github.com/a/b",
        "https://github.com@evil.example/a/b",
        "http://169.254.169.254/latest",
        "https://github.com/a/..",
        "https://github.com/a/b/../../c",
        "file:///etc/passwd",
      ].map(gitHubRepository),
    ).toEqual(Array.from({ length: 7 }, () => undefined));
    const { registry, asked } = answering({
      "https://registry.npmjs.org/ui": {
        versions: {},
        repository: { url: "http://169.254.169.254/a/b", directory: "../../x" },
      },
    });
    const facts = await registry.facts("ui", signal);
    expect(facts).toMatchObject({
      repository: undefined,
      directory: undefined,
    });
    expect(await registry.facts("../../evil", signal)).toBeUndefined();
    expect(asked.map(({ url }) => url)).toEqual([
      "https://registry.npmjs.org/ui",
    ]);
  });

  it("knows whose release a tag is", () => {
    expect(versionOfTag("v1.2.3", "ui")).toEqual(at("1.2.3"));
    expect(versionOfTag("ui@1.2.3", "@shop/ui")).toEqual(at("1.2.3"));
    expect(versionOfTag("cart@1.2.3", "@shop/ui")).toBeUndefined();
    expect(versionOfTag("nightly", "ui")).toBeUndefined();
  });
});
