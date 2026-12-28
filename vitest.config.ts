import { defineConfig } from "vitest/config";

// Every workspace package is its own Vitest project, so `pnpm test` at the
// root runs them all and `pnpm test` inside a package runs only its own.
// `doctor` is the installation's Doctor (`node doctor.js`), and
// `deployment` checks the compose stack, the Dockerfile and .env.example;
// `repository` checks across the repository, such as every failing pen-test
// being referenced by an assessment.
//
// `pnpm test --coverage` measures the apps' and packages' source with V8
// and writes coverage/lcov.info, which CI sends to Codecov. CI runs the
// tests in shards (`--shard=1/8` and so on), each sending its own report;
// Codecov merges them into the commit's figure.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      // Matched within each project, so `src/` of every app and package.
      include: ["**/src/**/*.{ts,tsx}"],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.d.ts",
        "**/test-setup.ts",
        "**/src/testing/**",
      ],
      reporter: ["text-summary", "lcov"],
      reportsDirectory: "coverage",
    },
    projects: [
      "apps/*",
      "packages/*",
      {
        test: {
          name: "deployment",
          include: ["docker/**/*.test.ts"],
          // Bringing the compose stack up builds the image.
          testTimeout: 1_200_000,
        },
      },
      {
        test: {
          name: "doctor",
          include: ["doctor/**/*.test.ts"],
          // They ask Docker, which may be slow to answer on a busy machine.
          testTimeout: 300_000,
        },
      },
      {
        test: {
          name: "repository",
          include: ["test/**/*.test.ts"],
        },
      },
    ],
  },
});
