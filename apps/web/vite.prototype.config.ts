import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The MCP Servers prototype (prototypes/mcp-servers/): the page on made-up
// data, built on its own into prototypes/mcp-servers/dist, never into the
// app's dist/. `pnpm prototype:serve` builds it and serves it on 3051, for
// the Owner to try and for e2e/'s frame-rate and screenshot runs.
export default defineConfig({
  root: fileURLToPath(new URL("prototypes/mcp-servers", import.meta.url)),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("src", import.meta.url)) },
  },
  base: "./",
  build: { emptyOutDir: true, chunkSizeWarningLimit: 4096 },
  preview: { port: 3051, strictPort: true, host: "127.0.0.1" },
});
