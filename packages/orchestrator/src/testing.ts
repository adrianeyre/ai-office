// Stand-ins other packages' tests use: Previews without Docker, and the fake
// GitHub over a real local Git remote.
export {
  fakePreviewHost,
  type FakePreview,
  type FakePreviewHost,
} from "./previews/fake-host.ts";
export { gitBackedGitHub, gitIn } from "./sandbox/git-backed-github.ts";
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
