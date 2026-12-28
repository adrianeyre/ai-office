import type { DeploymentStore } from "../deployments/store.ts";

// Which Notices say that a production Deployment failed (Texts and calls
// PRD, FR-724), from the Deployments themselves rather than a Notice's words.

/** How many of a Floor's Deployments are looked through. */
const looked = 50;

export const isFailedDeploymentNotice = async (
  deployments: Pick<DeploymentStore, "recent">,
  notice: { readonly id: string; readonly floorId: string | null },
): Promise<boolean> =>
  notice.floorId !== null &&
  (await deployments.recent(notice.floorId, looked)).some(
    ({ noticeId, environment, state }) =>
      noticeId === notice.id &&
      environment === "production" &&
      state !== "succeeded",
  );
