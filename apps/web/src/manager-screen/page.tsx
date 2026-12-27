import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { PageHeader } from "@/components/ui/page-header.tsx";

import { AgentLink } from "../agent-link.tsx";
import { floorQuery } from "../floors.ts";
import { FoundMessage } from "../found-in-search.tsx";
import {
  ManagerLog,
  managerChatQuery,
  useManagerConversation,
} from "../manager-chat.tsx";
import { usePhoneView } from "../phone-view.ts";
import { ManagerScreen, ManagerUsage } from "./screen.tsx";
import { openSearch, type ScreenSearch } from "./store.ts";

// The Manager Screen's page, `/floors/:floorId/manager` (its PRD, FR-477,
// FR-478). Its address may name a Skill to put in the box, a message to
// show, an Open Decision to open alone, a Starting Choice to open (with
// issues ticked) or an ended Grilling Session to review; each is taken once
// and then cleared from the address, so going back or reloading does not
// open it again. An archived Floor has only its conversation, to read.

/** What the address asks for, beside a message to show. */
export interface ManagerPageSearch extends ScreenSearch {
  readonly skill?: string | undefined;
}

export function ManagerChatPage({
  floorId,
  search = {},
  onSearchTaken,
  message,
  onBack,
}: {
  floorId: string;
  search?: ManagerPageSearch;
  onSearchTaken?: () => void;
  /** A message to show, as Office Search opens it. */
  message?: number | undefined;
  onBack?: () => void;
}) {
  const { data: chat, isError } = useQuery(managerChatQuery(floorId));
  const { data: floor } = useQuery(floorQuery(floorId));
  const conversation = useManagerConversation(floorId);
  const [skill, setSkill] = useState<{ name: string; seq: number }>();
  const asked = JSON.stringify(search);
  const [named, setNamed] = useState<string>();
  if (asked !== named) {
    setNamed(asked);
    const { skill: name } = search;
    if (name !== undefined) {
      setSkill({ name, seq: (skill?.seq ?? 0) + 1 });
    }
  }
  useEffect(() => {
    const wanted = JSON.parse(asked) as ManagerPageSearch;
    if (openSearch(floorId, wanted) || wanted.skill !== undefined) {
      onSearchTaken?.();
    }
  }, [asked, floorId, onSearchTaken]);
  // On a phone, the screen's Tools have the Manager's usage and its Model.
  const phone = usePhoneView();
  // A removed Floor's Manager is deleted with it: only its words are left.
  const removed = floor?.archivedAt != null;
  return (
    <section className="space-y-4">
      <PageHeader
        title={
          chat === undefined ? (
            "The Manager"
          ) : (
            <>
              Chat with{" "}
              {removed ? (
                chat.manager.name
              ) : (
                <AgentLink floorId={floorId} agentId={chat.manager.id}>
                  {() => chat.manager.name}
                </AgentLink>
              )}
            </>
          )
        }
        eyebrow={
          <Link to="/floor-settings/$floorId" params={{ floorId }}>
            {floor?.name ?? floorId}
          </Link>
        }
      >
        {chat !== undefined && !removed && (
          <p className="text-muted-foreground">
            The Manager of {floor?.name ?? floorId} · {chat.manager.aiProvider}{" "}
            {chat.manager.model}
          </p>
        )}
        {chat !== undefined && !removed && !phone && (
          <ManagerUsage floorId={floorId} manager={chat.manager} />
        )}
        {isError && (
          <p role="alert" className="text-sm text-destructive">
            There is no such Floor, or it has no Manager.
          </p>
        )}
        {removed && (
          <p role="note" className="rounded-md border p-3 text-sm">
            This Floor is archived: its chat can be read, but not added to.
          </p>
        )}
      </PageHeader>
      {message !== undefined ? (
        <FoundMessage
          chat="manager"
          id={message}
          name={conversation.name}
          floorId={floorId}
          onBack={() => onBack?.()}
        />
      ) : removed ? (
        <ManagerLog
          conversation={conversation}
          className="h-[70vh] flex-none"
        />
      ) : (
        <ManagerScreen
          floorId={floorId}
          conversation={conversation}
          skill={skill}
        />
      )}
    </section>
  );
}
