// @ts-check
import eslint from "@eslint/js";
import prettier from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  // `.sandcastle/` is the harness that runs agents on this repository, not
  // part of AI Office, `docs/` is prose, and `site/stageshow/` is the
  // Stageshow kit, vendored as published.
  globalIgnores([
    "**/dist/",
    "**/coverage/",
    "**/test-results/",
    "**/playwright-report/",
    ".sandcastle/",
    "docs/",
    "scaffolds/",
    "site/stageshow/",
  ]),
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
        // typescript-eslint 8.72's single-run Programs duplicate the project
        // service's, which takes `eslint .` past Node's default heap
        // (typescript-eslint/typescript-eslint#13109).
        disallowAutomaticSingleRunInference: true,
      },
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}", "site/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat["recommended-latest"]],
  },
  // Formatting is Prettier's job; this turns off every rule that disagrees.
  prettier,
);
