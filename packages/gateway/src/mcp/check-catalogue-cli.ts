import {
  mcpCatalogue,
  mcpCatalogueUrl,
  type McpCatalogueEntry,
} from "@ai-office/shared";

import { createUpstreamFetch } from "../upstream.ts";
import { checkCatalogueEntry } from "./check-catalogue.ts";

// `pnpm mcp:check-catalogue [id…]`: asks every service in the MCP Catalogue
// whether it still answers and signs in as its entry says (MCP Servers PRD,
// FR-341). Run by hand, never in CI: another company's outage is not ours.

const atOnce = 16;
const only = process.argv.slice(2);
const entries = mcpCatalogue.filter(
  ({ id }) => only.length === 0 || only.includes(id),
);
const { fetch } = createUpstreamFetch({ proxy: () => null });

const lines = new Map<McpCatalogueEntry, string>();
let wrong = 0;
const waiting = [...entries];
await Promise.all(
  Array.from({ length: atOnce }, async () => {
    for (let entry = waiting.shift(); entry; entry = waiting.shift()) {
      const { problems, notes } = await checkCatalogueEntry(fetch, entry);
      wrong += problems.length === 0 ? 0 : 1;
      lines.set(
        entry,
        [
          `${problems.length === 0 ? "ok   " : "WRONG"} ${entry.id}  ${mcpCatalogueUrl(entry)}`,
          ...problems.map((problem) => `        ${problem}`),
          ...notes.map((note) => `        (${note})`),
        ].join("\n"),
      );
    }
  }),
);
for (const entry of entries) {
  console.log(lines.get(entry));
}
console.log(
  `\n${String(entries.length)} checked, ${String(wrong)} not as the catalogue says.`,
);
process.exit(wrong === 0 && entries.length > 0 ? 0 : 1);
