import type { EventBus } from "@ai-office/events";
import type { FakeWorkflowRun } from "@ai-office/github/testing";
import type { DeploymentSettings } from "@ai-office/shared";

import {
  shop,
  watchedFloor,
  type WatchedFloor,
} from "../merge-watch/watched-floor.ts";
import type { NoticeRecord } from "../notices/store.ts";
import type { OfficeStores } from "../stores.ts";
import { createDeployments, type Deployments } from "./deployments.ts";

// For tests: a Floor whose default branch Merge Watch looks at, with a
// deployment workflow and its Environments set up.

export const deployWorkflow = `name: Deploy
run-name: Deploy \${{ inputs.environment }} \${{ inputs.deployment_id }}
on:
  workflow_dispatch:
    inputs:
      commit:
        required: true
      environment:
        required: true
      deployment_id:
        required: true
jobs:
  deploy:
    runs-on: ubuntu-latest
    environment: \${{ inputs.environment }}
    steps:
      - uses: actions/checkout@v5
        with:
          ref: \${{ inputs.commit }}
      - run: echo deploy
`;

export interface DeployingFloor extends WatchedFloor {
  /** The one in use: another after `restart`. */
  readonly deployments: Deployments;
  /** AI Office stops and starts again, on the same records. */
  restart(): Promise<void>;
  /** The Floor's runs of its workflow, oldest first. */
  runs(): FakeWorkflowRun[];
  /** The last run ends. */
  finish(conclusion?: string): Promise<void>;
  /** One pull request merges, and CI passes on it unless told not to. */
  land(
    title: string,
    options?: { files?: Record<string, string>; issue?: number; ci?: boolean },
  ): Promise<{ number: number; sha: string }>;
  deploysTo(settings: Partial<DeploymentSettings> | null): Promise<void>;
  lookAt(): Promise<void>;
  board(): Promise<NoticeRecord[]>;
}

export async function deployingFloor(
  options: {
    readonly staging?: string | null;
    readonly actions?: boolean;
    readonly settings?: null;
    readonly stores?: OfficeStores;
    readonly bus?: EventBus;
    readonly sameClock?: boolean;
  } = {},
): Promise<DeployingFloor> {
  const floor = await watchedFloor({
    ...(options.actions === undefined ? {} : { actions: options.actions }),
    ...(options.stores === undefined ? {} : { stores: options.stores }),
    ...(options.bus === undefined ? {} : { bus: options.bus }),
    ...(options.sameClock === undefined
      ? {}
      : { sameClock: options.sameClock }),
  });
  const make = () =>
    createDeployments({
      store: floor.stores.deployments,
      floors: floor.stores.floors,
      github: floor.github,
      mergeWatch: floor.watch,
      notices: floor.notices,
      events: floor.bus,
      // Never the same time twice, as it never is.
      now: () => {
        floor.pass(1);
        return floor.now();
      },
      onError: (error) => {
        floor.errors.push(error);
      },
    });
  let current = make();
  const deploysTo = async (settings: Partial<DeploymentSettings> | null) => {
    await floor.stores.floors.update("web-shop", {
      deployments:
        settings === null
          ? null
          : {
              workflow: "deploy.yml",
              production: "production",
              staging: "staging",
              ...settings,
            },
    });
  };
  let landed = 0;
  const all: DeployingFloor = {
    ...floor,
    get deployments() {
      return current;
    },
    async restart() {
      await current.stop();
      current = make();
    },
    runs: () => floor.fake.workflowRunsOn(shop),
    async finish(conclusion = "success") {
      const last = floor.fake.workflowRunsOn(shop).at(-1);
      if (last === undefined) {
        throw new Error("There is no run to end.");
      }
      floor.fake.moveWorkflowRun(shop, last.id, { conclusion });
      await current.look("web-shop");
    },
    async land(title, { files, issue, ci = true } = {}) {
      landed += 1;
      const number = await floor.open(
        title,
        files ?? { [`src/${String(landed)}.ts`]: `export {};\n` },
        issue,
      );
      const sha = await floor.merge(number);
      if (issue !== undefined) {
        await floor.bus.publish({
          type: "pull_request.merged",
          version: 1,
          floorId: "web-shop",
          issue,
          pullRequest: number,
          url: `https://github.com/${shop}/pull/${String(number)}`,
          sha,
          by: "app",
        });
      }
      if (ci) {
        floor.ci("success");
      }
      await current.look("web-shop");
      return { number, sha };
    },
    deploysTo,
    lookAt: () => current.look("web-shop"),
    board: () => floor.notices.open({ floorId: "web-shop" }),
    async close() {
      await current.stop();
      await floor.close();
    },
  };
  await floor.push(
    { ".github/workflows/deploy.yml": deployWorkflow },
    { message: "ci: a deployment workflow" },
  );
  floor.ci("success");
  if (options.settings !== null) {
    await deploysTo(
      options.staging === undefined ? {} : { staging: options.staging },
    );
  }
  await current.look("web-shop");
  return all;
}
