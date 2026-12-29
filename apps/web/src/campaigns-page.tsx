import {
  campaignListSchema,
  campaignProposalSchema,
  campaignSchema,
  defaultCampaignGroupSize,
  maxCampaignGroupSize,
  type Campaign,
  type CampaignGroup,
  type CampaignSummary,
  type PlaceState,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState, type ReactNode, type SyntheticEvent } from "react";

import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { PageHeader } from "@/components/ui/page-header.tsx";

import { getJson, readApiError, sendJson } from "./api.ts";
import { floorQuery } from "./floors.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Campaigns (Migration Campaigns PRD, FR-661 to FR-671): starting
// one, with a pattern the Manager may propose; confirming the files it
// finds; and its board, which shows what is done, under way and left, by
// group and by file, with each issue and pull request.

const pathOf = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/campaigns`;

const listQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "campaigns"],
    queryFn: () => getJson(pathOf(floorId), campaignListSchema),
  });
const boardQuery = (floorId: string, id: number) =>
  queryOptions({
    queryKey: ["floors", floorId, "campaigns", id],
    queryFn: () => getJson(`${pathOf(floorId)}/${String(id)}`, campaignSchema),
    refetchInterval: ({ state }) =>
      state.data?.status === "running" ||
      state.data?.groups.some(isUnderWay) === true
        ? 15_000
        : false,
  });

const statuses = {
  confirming: ["Waiting for you to confirm its files", "warning"],
  running: ["Running", "info"],
  paused: ["Paused", "neutral"],
  stopped: ["Stopped", "danger"],
  finished: ["Finished", "success"],
  ended: ["Ended", "neutral"],
} as const satisfies Record<
  CampaignSummary["status"],
  readonly [string, string]
>;

const groupStatuses = {
  filing: "Being filed",
  working: "Being worked",
  merged: "Merged, waiting for checks",
  done: "Done",
  failed: "Failed",
} as const satisfies Record<CampaignGroup["status"], string>;

function isUnderWay({ status }: Pick<CampaignGroup, "status">): boolean {
  return status === "filing" || status === "working" || status === "merged";
}

const filesText = (count: number): string =>
  `${count.toLocaleString("en-GB")} ${count === 1 ? "file" : "files"}`;

const textareaClass =
  "w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm";

const Problem = ({ text }: { readonly text: string | undefined }) =>
  text === undefined ? null : (
    <p role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );

/** Sends changes to a Floor's Campaigns, saying what went wrong. */
function useSending(floorId: string) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** The answer, or undefined when it was refused. */
  const send = async (
    method: "POST" | "PATCH",
    path: string,
    body: unknown,
  ): Promise<unknown> => {
    setPending(true);
    setProblem(undefined);
    try {
      const response = await sendJson(
        method,
        `${pathOf(floorId)}${path}`,
        body,
        session?.csrfToken,
      );
      if (!response.ok) {
        const { problems, message } = await readApiError(response);
        setProblem(
          problems?.join(" ") ?? message ?? "AI Office could not do that.",
        );
        return undefined;
      }
      return (await response.json()) as unknown;
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
      return undefined;
    } finally {
      setPending(false);
    }
  };
  /** Sends one, and keeps the Campaign it answers with. */
  const change = async (
    method: "POST" | "PATCH",
    path: string,
    body: unknown = {},
  ): Promise<Campaign | undefined> => {
    const answer = await send(method, path, body);
    if (answer === undefined) {
      return undefined;
    }
    const campaign = campaignSchema.parse(answer);
    queryClient.setQueryData(
      boardQuery(floorId, campaign.id).queryKey,
      campaign,
    );
    await queryClient.invalidateQueries({
      queryKey: listQuery(floorId).queryKey,
      exact: true,
    });
    return campaign;
  };
  return { pending, problem, send, change };
}

function NewCampaign({
  floorId,
  onCreated,
}: {
  readonly floorId: string;
  readonly onCreated: (id: number) => void;
}) {
  const id = useId();
  const { pending, problem, send, change } = useSending(floorId);
  const [draft, setDraft] = useState({
    name: "",
    instructions: "",
    pattern: "",
    globs: "",
    groupSize: String(defaultCampaignGroupSize),
  });
  const field = (name: keyof typeof draft) => ({
    id: `${id}-${name}`,
    value: draft[name],
    onChange: (event: { readonly target: { readonly value: string } }) => {
      setDraft({ ...draft, [name]: event.target.value });
    },
  });
  const propose = async () => {
    const answer = await send("POST", "/propose", {
      words: draft.instructions,
    });
    if (answer !== undefined) {
      const { pattern, globs } = campaignProposalSchema.parse(answer);
      setDraft((now) => ({ ...now, pattern, globs: globs.join("\n") }));
    }
  };
  const create = async (event: SyntheticEvent) => {
    event.preventDefault();
    const created = await change("POST", "", {
      name: draft.name,
      instructions: draft.instructions,
      pattern: draft.pattern,
      globs: draft.globs.split("\n").filter((glob) => glob.trim() !== ""),
      groupSize: Number(draft.groupSize),
    });
    if (created !== undefined) {
      onCreated(created.id);
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>New Campaign</h2>
        </CardTitle>
        <CardDescription>
          One large change, made as many small pull requests. You confirm the
          files, then merge a sample; the rest follow it, one group at a time.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          aria-label="New Campaign"
          className="space-y-4"
          onSubmit={(event) => void create(event)}
        >
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input
              required
              maxLength={100}
              placeholder="Rename oldName to newName"
              {...field("name")}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-instructions`}>What to change</Label>
            <textarea
              required
              rows={4}
              maxLength={8000}
              className={textareaClass}
              {...field("instructions")}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-pattern`}>Search pattern</Label>
            <Input
              required
              maxLength={500}
              autoComplete="off"
              spellCheck={false}
              placeholder="oldName\("
              aria-describedby={`${id}-pattern-hint`}
              {...field("pattern")}
            />
            <p
              id={`${id}-pattern-hint`}
              className="text-sm text-muted-foreground"
            >
              An extended regular expression, as git grep -E reads it. A file
              with a match is one to change, and it is done when it no longer
              matches.
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending || draft.instructions.trim() === ""}
              onClick={() => void propose()}
            >
              Have the Manager propose one
            </Button>
          </div>
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-globs`}>Which files, one per line</Label>
              <textarea
                rows={2}
                spellCheck={false}
                placeholder={"src/**\n!**/*.test.ts"}
                className={textareaClass}
                {...field("globs")}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-groupSize`}>Files a group</Label>
              <Input
                type="number"
                required
                min={1}
                max={maxCampaignGroupSize}
                {...field("groupSize")}
              />
            </div>
          </div>
          <Problem text={problem} />
          <Button type="submit" pending={pending}>
            Find the files
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function ConfirmFiles({
  campaign,
  pending,
  onConfirm,
}: {
  readonly campaign: Campaign;
  readonly pending: boolean;
  readonly onConfirm: (leaveOut: readonly string[]) => void;
}) {
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const left = campaign.places.length - out.size;
  return (
    <section aria-label="Confirm the files" className="space-y-3">
      <p className="text-sm">
        {filesText(campaign.places.length)} match. Untick any to leave out, then
        confirm. Nothing begins before.
      </p>
      <ul
        aria-label="Files"
        className="max-h-96 overflow-y-auto rounded-lg border p-3 text-sm"
      >
        {campaign.places.map(({ path }) => (
          <li key={path}>
            <label className="flex items-start gap-2 py-0.5">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0"
                checked={!out.has(path)}
                onChange={() => {
                  const next = new Set(out);
                  if (!next.delete(path)) {
                    next.add(path);
                  }
                  setOut(next);
                }}
              />
              <code className="min-w-0 break-all">{path}</code>
            </label>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        disabled={pending || left === 0}
        onClick={() => {
          onConfirm([...out]);
        }}
      >
        Confirm {filesText(left)} and begin
      </Button>
    </section>
  );
}

function ChangeCampaign({
  campaign,
  pending,
  onSave,
}: {
  readonly campaign: Campaign;
  readonly pending: boolean;
  readonly onSave: (instructions: string, groupSize: number) => void;
}) {
  const id = useId();
  const [instructions, setInstructions] = useState(campaign.instructions);
  const [size, setSize] = useState(String(campaign.groupSize));
  return (
    <form
      aria-label="Change it"
      className="space-y-3 rounded-lg border p-3"
      onSubmit={(event: SyntheticEvent) => {
        event.preventDefault();
        onSave(instructions, Number(size));
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-instructions`}>What to change</Label>
        <textarea
          id={`${id}-instructions`}
          required
          rows={4}
          maxLength={8000}
          className={textareaClass}
          value={instructions}
          onChange={(event) => {
            setInstructions(event.target.value);
          }}
        />
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-size`}>Files a group</Label>
          <Input
            id={`${id}-size`}
            type="number"
            required
            min={1}
            max={maxCampaignGroupSize}
            value={size}
            onChange={(event) => {
              setSize(event.target.value);
            }}
          />
        </div>
        <Button type="submit" variant="outline" disabled={pending}>
          Save for the groups to come
        </Button>
      </div>
    </form>
  );
}

function Group({ group }: { readonly group: CampaignGroup }) {
  return (
    <li className="item-row space-y-1 rounded-lg border p-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium">
          {group.sample ? "The sample" : `Group ${String(group.number)}`}
        </span>
        <Badge tone={group.status === "failed" ? "danger" : "neutral"}>
          {groupStatuses[group.status]}
        </Badge>
        {group.issue !== null && group.url !== null && (
          <a
            href={group.url}
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            Issue #{group.issue}
          </a>
        )}
        {group.pullRequest !== null && (
          <a
            href={group.pullRequest.url}
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            PR #{group.pullRequest.number}
          </a>
        )}
      </p>
      {group.reason !== "" && (
        <p className="break-words text-destructive">{group.reason}</p>
      )}
      <details>
        <summary className="cursor-pointer">
          {filesText(group.files.length)}
        </summary>
        <ul className="mt-1">
          {group.files.map((path) => (
            <li key={path}>
              <code className="break-all">{path}</code>
            </li>
          ))}
        </ul>
      </details>
    </li>
  );
}

/** Files in one state that are in no group shown beside them. */
function Files({
  campaign,
  states,
  label,
  open = false,
}: {
  readonly campaign: Campaign;
  readonly states: readonly PlaceState[];
  readonly label: string;
  readonly open?: boolean;
}) {
  const places = campaign.places.filter(({ state }) => states.includes(state));
  return places.length === 0 ? null : (
    <details open={open} className="rounded-lg border p-3 text-sm">
      <summary className="cursor-pointer">
        {filesText(places.length)} {label}
      </summary>
      <ul className="mt-1 max-h-96 overflow-y-auto">
        {places.map(({ path }) => (
          <li key={path}>
            <code className="break-all">{path}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Column({
  title,
  count,
  children,
}: {
  readonly title: string;
  readonly count: number;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-2">
      <h3 id={id} className="font-medium">
        {title}{" "}
        <span className="text-muted-foreground">
          {count.toLocaleString("en-GB")}
        </span>
      </h3>
      {children}
    </section>
  );
}

export function CampaignBoard({
  floorId,
  id,
}: {
  readonly floorId: string;
  readonly id: number;
}) {
  const { data: campaign, error } = useQuery(boardQuery(floorId, id));
  const { pending, problem, change } = useSending(floorId);
  const [ending, setEnding] = useState(false);
  if (campaign === undefined) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {error === null ? "Reading the Campaign…" : error.message}
      </p>
    );
  }
  const { status, counts, groups } = campaign;
  const [name, tone] = statuses[status];
  const total =
    counts.done + counts.under_way + counts.left + counts.still_matches;
  const act = (action: string, body?: unknown) =>
    void change("POST", `/${String(id)}/${action}`, body);
  const waits =
    status === "confirming" || status === "paused" || status === "stopped";
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 break-words">{campaign.name}</h2>
          <Badge tone={tone}>{name}</Badge>
        </CardTitle>
        <CardDescription className="break-words">
          Files that match <code>{campaign.pattern}</code>
          {campaign.globs.length > 0 && (
            <>
              {" "}
              in <code>{campaign.globs.join(" ")}</code>
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {campaign.waiting !== "" && (
          <p role="status" className="text-sm">
            {campaign.waiting}
          </p>
        )}
        {status === "confirming" ? (
          <ConfirmFiles
            campaign={campaign}
            pending={pending}
            onConfirm={(leaveOut) => {
              act("confirm", { leaveOut });
            }}
          />
        ) : (
          <>
            <div className="space-y-1">
              <progress
                className="h-2 w-full"
                max={total}
                value={counts.done}
                aria-label="Files done"
              />
              <p className="text-sm text-muted-foreground">
                {counts.done.toLocaleString("en-GB")} of {filesText(total)} done
              </p>
            </div>
            {!campaign.sampleApproved && status === "running" && (
              <p className="text-sm">
                Nothing else begins until you have merged the sample.
              </p>
            )}
            <div className="grid gap-4 md:grid-cols-3">
              <Column title="Done" count={counts.done}>
                <ul className="space-y-2">
                  {groups
                    .filter((group) => group.status === "done")
                    .map((group) => (
                      <Group key={group.number} group={group} />
                    ))}
                </ul>
                <Files campaign={campaign} states={["done"]} label="done" />
                <Files
                  campaign={campaign}
                  states={["still_matches"]}
                  label="still matching after their group merged"
                  open
                />
              </Column>
              <Column title="Under way" count={counts.under_way}>
                <ul className="space-y-2">
                  {groups.filter(isUnderWay).map((group) => (
                    <Group key={group.number} group={group} />
                  ))}
                </ul>
              </Column>
              <Column title="Left" count={counts.left}>
                <Files campaign={campaign} states={["left"]} label="left" />
                <ul className="space-y-2">
                  {groups
                    .filter((group) => group.status === "failed")
                    .map((group) => (
                      <Group key={group.number} group={group} />
                    ))}
                </ul>
                <Files
                  campaign={campaign}
                  states={["left_out"]}
                  label="you left out"
                />
              </Column>
            </div>
          </>
        )}
        {waits && (
          <ChangeCampaign
            key={`${campaign.instructions}\n${String(campaign.groupSize)}`}
            campaign={campaign}
            pending={pending}
            onSave={(instructions, groupSize) =>
              void change("PATCH", `/${String(id)}`, {
                instructions,
                groupSize,
              })
            }
          />
        )}
        <Problem text={problem} />
        {status !== "finished" && status !== "ended" && (
          <div className="flex flex-wrap items-center gap-3">
            {status === "running" && (
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={() => {
                  act("pause");
                }}
              >
                Pause
              </Button>
            )}
            {(status === "paused" || status === "stopped") && (
              <Button
                type="button"
                disabled={pending}
                onClick={() => {
                  act("resume");
                }}
              >
                Resume
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                if (ending) {
                  act("end");
                }
                setEnding(!ending);
              }}
            >
              {ending ? "End it for good" : "End"}
            </Button>
            {ending && (
              <p role="status" className="text-sm text-muted-foreground">
                It cannot be resumed. The group under way finishes.
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function CampaignsPage({
  floorId,
  campaignId,
  onCampaignChange,
}: {
  readonly floorId: string;
  readonly campaignId?: number | undefined;
  readonly onCampaignChange: (id: number | undefined) => void;
}) {
  const { data: floor } = useQuery(floorQuery(floorId));
  const { data, error } = useQuery(listQuery(floorId));
  return (
    <section className="max-w-5xl space-y-4">
      <PageHeader
        title="Campaigns"
        eyebrow={
          <Link to="/floor-settings/$floorId" params={{ floorId }}>
            {floor?.name ?? floorId}
          </Link>
        }
        description={
          <>
            Large changes made as many small pull requests, one after another.
          </>
        }
      />
      {error !== null && <Problem text={error.message} />}
      {data !== undefined && data.campaigns.length > 0 && (
        <ul aria-label="Campaigns" className="divide-y rounded-lg border">
          {data.campaigns.map((campaign) => {
            const [name, tone] = statuses[campaign.status];
            return (
              <li
                key={campaign.id}
                className="item-row flex flex-wrap items-center gap-3 p-3 text-sm"
              >
                <span className="min-w-0 flex-1 break-words">
                  {campaign.name}
                </span>
                <Badge tone={tone}>{name}</Badge>
                <span className="text-muted-foreground">
                  {campaign.counts.done} done,{" "}
                  {campaign.counts.left + campaign.counts.under_way} to go
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-pressed={campaign.id === campaignId}
                  aria-label={`Show ${campaign.name}`}
                  onClick={() => {
                    onCampaignChange(
                      campaign.id === campaignId ? undefined : campaign.id,
                    );
                  }}
                >
                  Board
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {campaignId !== undefined && (
        <CampaignBoard key={campaignId} floorId={floorId} id={campaignId} />
      )}
      {floor?.archivedAt === null && (
        <NewCampaign floorId={floorId} onCreated={onCampaignChange} />
      )}
    </section>
  );
}
