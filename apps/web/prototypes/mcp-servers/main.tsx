import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "./styles.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { eventSources } from "../../src/event-stream.ts";
import type { CatalogueSearch } from "../../src/mcp-servers/catalogue-search.ts";
import { McpCataloguePage } from "../../src/mcp-servers/mcp-catalogue-page.tsx";
import {
  McpServersPage,
  type McpServersSearch,
} from "../../src/mcp-servers/mcp-servers-page.tsx";
import { NoticeBoardPage } from "../../src/notice-board.tsx";
import {
  createFakeMcpOffice,
  type FakeMcpOffice,
} from "../../src/testing/fake-mcp-office.ts";
import {
  busyMcpOffice,
  smallMcpOffice,
} from "../../src/testing/mcp-office-data.ts";
import { Controls } from "./controls.tsx";

// The MCP Servers prototype (MCP Servers PRD, FR-307): the page itself, on
// a made-up office in the browser, with a bar that plays calls, errors and
// a question. `?office=small|busy|empty`, `?theme=dark` and `?bar=off`
// choose how it opens, for screenshots and the frame-rate test. It is
// built on its own (vite.prototype.config.ts), never into the app.

const asked = new URLSearchParams(window.location.search);
const offices: Record<string, () => FakeMcpOffice> = {
  small: () => smallMcpOffice().office,
  busy: busyMcpOffice,
  empty: createFakeMcpOffice,
};
const which = asked.get("office") ?? "small";
const office = (offices[which] ?? busyMcpOffice)();

const theme =
  asked.get("theme") ?? document.documentElement.dataset["theme"] ?? undefined;
document.documentElement.classList.toggle(
  "dark",
  theme === "dark" ||
    (theme === undefined &&
      window.matchMedia("(prefers-color-scheme: dark)").matches),
);
window.fetch = (input, init) => office.fetch(input, init);
eventSources.open = (url) => office.openStream(url);
// The frame-rate and pulse tests play calls through it.
Object.assign(window, { mcpOffice: office });

const root = createRootRoute({
  component: () => (
    <div className="min-h-dvh bg-background">
      {asked.get("bar") !== "off" && <Controls office={office} which={which} />}
      <main className="mx-auto max-w-[90rem] px-4 py-6 sm:px-6 lg:px-8">
        <Outlet />
      </main>
    </div>
  ),
});
const page = createRoute({
  getParentRoute: () => root,
  path: "/mcp-servers",
  validateSearch: (search): McpServersSearch => search,
  component: function Page() {
    const search = page.useSearch();
    const navigate = page.useNavigate();
    return (
      <McpServersPage
        search={search}
        onSearchChange={(next) => {
          void navigate({ search: next, replace: true });
        }}
      />
    );
  },
});
const catalogue = createRoute({
  getParentRoute: () => root,
  path: "/mcp-servers/catalogue",
  validateSearch: (search): CatalogueSearch => search,
  component: function Catalogue() {
    const search = catalogue.useSearch();
    const navigate = catalogue.useNavigate();
    return (
      <McpCataloguePage
        search={search}
        onSearchChange={(next) => {
          void navigate({ search: next, replace: true });
        }}
        onAdded={({ id }) => {
          void navigate({
            to: "/mcp-servers",
            search: { server: id, added: true },
          });
        }}
      />
    );
  },
});
const board = createRoute({
  getParentRoute: () => root,
  path: "/notices",
  component: () => (
    <div className="space-y-4">
      <Link to="/mcp-servers" className="underline underline-offset-4">
        Back to MCP Servers
      </Link>
      <NoticeBoardPage onFloorChange={() => undefined} />
    </div>
  ),
});

const router = createRouter({
  routeTree: root.addChildren([page, catalogue, board]),
  history: createMemoryHistory({
    initialEntries: [
      `/mcp-servers${asked.get("open") === null ? "" : `?server=${asked.get("open") ?? ""}`}`,
    ],
  }),
});

const element = document.getElementById("root");
if (element === null) {
  throw new Error("index.html has no #root element.");
}
createRoot(element).render(
  <StrictMode>
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  </StrictMode>,
);
