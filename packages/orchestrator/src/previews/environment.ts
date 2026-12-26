import type { FloorSecretValue } from "../sandbox/environment.ts";
import {
  isReservedEnvironmentName,
  refuseAiAccountCredentialShapes,
  sandboxRelayProxy,
} from "../sandbox/environment.ts";

// What a Preview's environment holds (Seeing the change PRD, FR-263): the
// port to serve on, the proxy that is its only way out, and the Floor
// Secrets the Owner ticked for Preview. Never a Gateway Key, a GitHub token
// or anything else a sandbox is given: a Preview shows its app to a
// browser, so whatever it holds may be shown too.

/** The Floor Secrets ticked for Preview, by name. */
export const previewSecrets = (
  secrets: readonly FloorSecretValue[],
): Record<string, string> =>
  Object.fromEntries(
    secrets
      .filter(
        ({ name, value, stages }) =>
          stages.includes("preview") &&
          value !== "" &&
          !isReservedEnvironmentName(name),
      )
      .map(({ name, value }) => [name, value]),
  );

/** A Preview's whole environment. */
export function previewEnvironment(options: {
  readonly port: number;
  readonly secrets: readonly FloorSecretValue[];
}): Record<string, string> {
  // Its own servers are reached directly, the rest through the relay.
  const direct = "sandbox-relay,localhost,127.0.0.1";
  const environment = {
    ...previewSecrets(options.secrets),
    PORT: String(options.port),
    // The relay reaches it on its network, never on its own loopback.
    HOST: "0.0.0.0",
    HTTPS_PROXY: sandboxRelayProxy,
    https_proxy: sandboxRelayProxy,
    HTTP_PROXY: sandboxRelayProxy,
    http_proxy: sandboxRelayProxy,
    NO_PROXY: direct,
    no_proxy: direct,
  };
  refuseAiAccountCredentialShapes(environment);
  return environment;
}
