import {
  dockerLines,
  dockerOutput,
  sandboxImages,
  sandboxNetwork,
} from "@ai-office/orchestrator";
import type { RunnerReadiness } from "@ai-office/shared";

// Whether this machine can hold a sandbox within AI Office's limits (Remote
// sandbox runners PRD, FR-578): Docker on Linux that enforces the memory
// and process limits, the sandbox relay, and a network with no route out.
// AI Office gives no work to a machine that says it cannot.

type Docker = (args: readonly string[]) => Promise<string>;

export async function checkMachine(options: {
  /** The Docker network this machine's sandbox relay is on. */
  readonly network: string;
  readonly docker?: Docker;
  readonly makeNetwork?: typeof sandboxNetwork;
}): Promise<RunnerReadiness> {
  const docker = options.docker ?? dockerOutput;
  const images: string[] = [];
  const cannot = (problem: string): RunnerReadiness => ({ problem, images });
  let info: { OSType?: string; MemoryLimit?: boolean; PidsLimit?: boolean };
  try {
    info = JSON.parse(
      await docker(["info", "--format", "{{json .}}"]),
    ) as typeof info;
  } catch {
    return cannot("Docker does not answer on this machine.");
  }
  if (info.OSType !== "linux") {
    return cannot("Its Docker does not run Linux containers.");
  }
  if (info.MemoryLimit !== true || info.PidsLimit !== true) {
    return cannot(
      "Its Docker cannot limit a sandbox's memory and processes: the kernel's cgroup limits are off.",
    );
  }
  for (const image of new Set(Object.values(sandboxImages))) {
    const found = await docker(["image", "inspect", image]).then(
      () => true,
      () => false,
    );
    if (found) {
      images.push(image);
    }
  }
  if (images.length === 0) {
    return cannot(
      "It has no sandbox image: docker/runner/start.sh builds them.",
    );
  }
  let network;
  try {
    network = await (options.makeNetwork ?? sandboxNetwork)(options.network);
  } catch {
    return cannot("Its sandbox relay is not running.");
  }
  try {
    const [internal] = dockerLines(
      await docker([
        "network",
        "inspect",
        "--format",
        "{{.Internal}}",
        network.name,
      ]),
    );
    if (internal !== "true") {
      return cannot("Its sandboxes' networks have a route out.");
    }
  } catch {
    return cannot("Its sandboxes' networks could not be checked.");
  } finally {
    await network.remove();
  }
  return { problem: null, images };
}
