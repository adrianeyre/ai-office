import { defineProject } from "vitest/config";

export default defineProject({
  test: { name: "@ai-office/runner", testTimeout: 60_000, hookTimeout: 60_000 },
});
