import { describe, expect, it } from "vitest";

import type { DeploymentRecord } from "../deployments/store.ts";
import { isFailedDeploymentNotice } from "./failed-deployment.ts";

// Which Notices ring as a failed production Deployment (Texts and calls PRD,
// FR-724): told from the Deployment that raised it, never from its words.

const deployments = (
  rows: Pick<DeploymentRecord, "noticeId" | "environment" | "state">[],
) => ({ recent: () => Promise.resolve(rows as DeploymentRecord[]) });

const notice = { id: "notice-1", floorId: "web-shop" };

describe("a failed production Deployment's Notice", () => {
  it.each([
    ["failed", "production", "notice-1", true],
    ["unknown", "production", "notice-1", true],
    ["succeeded", "production", "notice-1", false],
    ["failed", "staging", "notice-1", false],
    ["failed", "production", "notice-2", false],
  ] as const)(
    "%s in %s, told by %s: %s",
    async (state, environment, id, is) => {
      expect(
        await isFailedDeploymentNotice(
          deployments([{ noticeId: id, environment, state }]),
          notice,
        ),
      ).toBe(is);
    },
  );

  it("is never one about the whole Office", async () => {
    expect(
      await isFailedDeploymentNotice(
        deployments([
          { noticeId: "notice-1", environment: "production", state: "failed" },
        ]),
        { ...notice, floorId: null },
      ),
    ).toBe(false);
  });
});
