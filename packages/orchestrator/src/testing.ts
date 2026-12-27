// Stand-ins other packages' tests use: Previews without Docker, and the fake
// GitHub over a real local Git remote.
export {
  fakePreviewHost,
  type FakePreview,
  type FakePreviewHost,
} from "./previews/fake-host.ts";
export {
  createFakeSentry,
  type FakeSentry,
  type FakeSentryError,
} from "./production-watch/fake-sentry.ts";
export {
  createFakeUnleash,
  type FakeUnleash,
} from "./staged-rollouts/fake-unleash.ts";
export { gitBackedGitHub, gitIn } from "./sandbox/git-backed-github.ts";
