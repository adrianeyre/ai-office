import type { Notice } from "@ai-office/shared";

import type { NoticeRecord } from "./store.ts";

/** A Notice as the API sends it. */
export const noticeBody = (notice: NoticeRecord): Notice => ({
  ...notice,
  links: notice.links.map((link) => ({ ...link })),
  positions: notice.positions.map((position) => ({ ...position })),
  actions: [...notice.actions],
  createdAt: notice.createdAt.toISOString(),
  dismissedAt: notice.dismissedAt?.toISOString() ?? null,
  actedAt: notice.actedAt?.toISOString() ?? null,
});
