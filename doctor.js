// `node doctor.js`: checks this AI Office installation and says how to fix
// what is wrong, changing nothing (Doctor PRD). Everything it does is in
// `doctor/`, in TypeScript, which an old Node cannot run: this file is plain
// JavaScript, so that an old Node is told so, not shown a syntax error.
//
// It needs Node and nothing AI Office installs. `pnpm run doctor` runs it
// too. Plain `pnpm doctor` is a command of pnpm's own, which checks pnpm.
import console from "node:console";
import process from "node:process";

const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
// Where Node began running TypeScript without a flag.
const runsTypeScript =
  major > 23 || (major === 23 && minor >= 6) || (major === 22 && minor >= 18);

if (runsTypeScript) {
  const { main } = await import("./doctor/main.ts");
  process.exitCode = await main(process.argv.slice(2));
} else {
  const check = {
    id: "node",
    group: "This machine",
    name: "Node",
    status: "problem",
    message: `This is Node ${process.versions.node}, which is too old to run AI Office, or its other checks.`,
    fix: "Install Node 26 or later: docs/guide/running.md, Install the prerequisites.",
  };
  console.log(
    process.argv.includes("--json")
      ? JSON.stringify({ ok: false, checks: [check] }, null, 2)
      : `Problem  ${check.name}: ${check.message}\n         ${check.fix}`,
  );
  process.exitCode = 1;
}
