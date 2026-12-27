// Stand-ins for tests that work issues through whole sandboxes, as a Runner's
// do. Apart from `testing.ts`, as they bring the orchestrator with them, which
// the browser tests, whose types are a browser's too, do not take.
export {
  createFakeSandbox,
  say,
  type FakeSandbox,
} from "./sandbox/fake-sandbox.ts";
export {
  approve,
  repository as scenarioRepository,
  scenario,
  type Scenario,
  type ScenarioOptions,
} from "./work/scenario.ts";
export { copiedSandbox } from "./runners/copied-sandbox.ts";
export { gitBackedGitHub, gitIn } from "./sandbox/git-backed-github.ts";
