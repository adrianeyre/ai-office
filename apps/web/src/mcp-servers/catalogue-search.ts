import {
  mcpCatalogue,
  mcpCategories,
  mcpSignInTypes,
  type McpCatalogueEntry,
  type McpCategory,
  type McpSignInType,
} from "@ai-office/shared";

// Finding a service in the MCP Catalogue (MCP Servers PRD, FR-310).

export interface CatalogueSearch {
  /** Words to find, each in the name, category, type or description. */
  readonly q?: string | undefined;
  readonly category?: McpCategory | undefined;
  readonly type?: McpSignInType | undefined;
}

const byName = new Intl.Collator("en-GB", { sensitivity: "base" });

const textOf = (entry: McpCatalogueEntry): string =>
  [
    entry.name,
    entry.about,
    mcpCategories[entry.category],
    mcpSignInTypes[entry.signIn],
  ]
    .join("\n")
    .toLowerCase();

const texts = new Map(mcpCatalogue.map((entry) => [entry, textOf(entry)]));

const keysOf = <Key extends string>(names: Readonly<Record<Key, string>>) =>
  Object.keys(names) as Key[];

/** What a search finds, by category, and how many each filter would. */
export function searchCatalogue({ q = "", category, type }: CatalogueSearch) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matching = mcpCatalogue.filter((entry) =>
    words.every((word) => texts.get(entry)?.includes(word)),
  );
  const inCategory = (entry: McpCatalogueEntry) =>
    category === undefined || entry.category === category;
  const ofType = (entry: McpCatalogueEntry) =>
    type === undefined || entry.signIn === type;
  const found = matching.filter((each) => inCategory(each) && ofType(each));
  const categories = keysOf(mcpCategories).sort((a, b) =>
    byName.compare(mcpCategories[a], mcpCategories[b]),
  );
  return {
    count: found.length,
    groups: categories.flatMap((each) => {
      const entries = found
        .filter((entry) => entry.category === each)
        .sort((a, b) => byName.compare(a.name, b.name));
      return entries.length === 0 ? [] : [{ category: each, entries }];
    }),
    // Each filter counts what the rest of the search leaves it.
    categories: categories.map((value) => ({
      value,
      name: mcpCategories[value],
      count: matching.filter(
        (entry) => ofType(entry) && entry.category === value,
      ).length,
    })),
    types: keysOf(mcpSignInTypes).map((value) => ({
      value,
      name: mcpSignInTypes[value],
      count: matching.filter(
        (entry) => inCategory(entry) && entry.signIn === value,
      ).length,
    })),
  };
}
