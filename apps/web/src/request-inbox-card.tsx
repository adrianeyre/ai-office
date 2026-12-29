import {
  adoptedRequestSchema,
  maxAdoptedBodyLength,
  maxAdoptedTitleLength,
  maxDismissedRequests,
  requestInboxSchema,
  type AdoptedRequest,
  type Floor,
  type InboxRequest,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type SyntheticEvent } from "react";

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

import { getJson, readApiError, sendJson } from "./api.ts";
import { sessionQuery } from "./session.ts";

// A Floor's Request Inbox in its settings (Request inbox PRD, FR-352,
// FR-354, FR-355, FR-357, FR-358; ADR 0029): the issues other people
// opened. Their titles and text are somebody else's, so they are shown as
// plain text and never put in the boxes the Owner writes in: adopting one
// files only what the Owner types.

const requestsPath = (floorId: string) =>
  `/api/floors/${encodeURIComponent(floorId)}/requests`;

const requestInboxQuery = (floorId: string) =>
  queryOptions({
    queryKey: ["floors", floorId, "requests"],
    queryFn: () => getJson(requestsPath(floorId), requestInboxSchema),
  });

/** Sends a change; its problem in words, or the answer. */
async function change(
  path: string,
  body: object,
  csrfToken: string | undefined,
): Promise<{ readonly problem: string } | { readonly answer: Response }> {
  try {
    const response = await sendJson("POST", path, body, csrfToken);
    if (response.ok) {
      return { answer: response };
    }
    const { problems, message } = await readApiError(response);
    return {
      problem: problems?.join(" ") ?? message ?? "AI Office could not do that.",
    };
  } catch (failure) {
    return {
      problem: failure instanceof Error ? failure.message : String(failure),
    };
  }
}

function AdoptForm({
  floorId,
  request,
  csrfToken,
  onAdopted,
  onCancel,
}: {
  readonly floorId: string;
  readonly request: InboxRequest;
  readonly csrfToken: string | undefined;
  readonly onAdopted: (adopted: AdoptedRequest) => void;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tellReporter, setTellReporter] = useState(true);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string>();

  const adopt = async (event: SyntheticEvent) => {
    event.preventDefault();
    setPending(true);
    setProblem(undefined);
    const sent = await change(
      `${requestsPath(floorId)}/${String(request.issue)}/adopt`,
      { title, body, tellReporter },
      csrfToken,
    );
    setPending(false);
    if ("problem" in sent) {
      setProblem(sent.problem);
      return;
    }
    onAdopted(adoptedRequestSchema.parse(await sent.answer.json()));
  };

  return (
    <form
      aria-label={`Adopt request #${String(request.issue)}`}
      onSubmit={(event) => void adopt(event)}
      className="space-y-3 rounded-lg border p-3"
    >
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        Write what you want done in your own words. Agents are given only this,
        never the text above.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-title`}>Title</Label>
        <Input
          id={`${id}-title`}
          autoFocus
          autoComplete="off"
          required
          maxLength={maxAdoptedTitleLength}
          aria-describedby={`${id}-hint`}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-body`}>Description</Label>
        <textarea
          id={`${id}-body`}
          rows={5}
          required
          maxLength={maxAdoptedBodyLength}
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
          }}
          className="w-full rounded-lg border border-input bg-card px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 md:text-sm dark:bg-input/30"
        />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4"
          checked={tellReporter}
          onChange={(event) => {
            setTellReporter(event.target.checked);
          }}
        />
        Tell the reporter with one comment on their issue
      </label>
      {problem !== undefined && (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" pending={pending}>
          {pending ? "Adopting…" : "Adopt"}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function RequestInboxCard({ floor }: { readonly floor: Floor }) {
  const queryClient = useQueryClient();
  const { data: session } = useQuery(sessionQuery);
  const { data, error, isPending } = useQuery(requestInboxQuery(floor.id));
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [adopting, setAdopting] = useState<number>();
  const [dismissing, setDismissing] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState("");
  const [adopted, setAdopted] = useState<AdoptedRequest>();
  const archived = floor.archivedAt !== null;
  const requests = data?.requests ?? [];
  // What was chosen may have left the inbox since.
  const ticked = requests
    .map(({ issue }) => issue)
    .filter((issue) => chosen.has(issue));

  const refresh = () =>
    queryClient.invalidateQueries(requestInboxQuery(floor.id));

  const dismiss = async () => {
    setDismissing(true);
    setProblem(undefined);
    const issues = ticked.slice(0, maxDismissedRequests);
    const sent = await change(
      `${requestsPath(floor.id)}/dismiss`,
      { issues },
      session?.csrfToken,
    );
    setDismissing(false);
    if ("problem" in sent) {
      setProblem(sent.problem);
      return;
    }
    setChosen(new Set());
    setAdopted(undefined);
    setDone(
      issues.length === 1
        ? "1 request dismissed."
        : `${String(issues.length)} requests dismissed.`,
    );
    await refresh();
  };

  return (
    <Card id="request-inbox">
      <CardHeader>
        <CardTitle>
          <h2>Request inbox</h2>
        </CardTitle>
        <CardDescription>
          Issues other people opened on this repository. No Agent sees them.
          Adopt one by writing it in your own words, or dismiss it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p role="status" className="text-sm empty:hidden">
          {done}
          {adopted !== undefined && (
            <>
              Adopted as{" "}
              <a
                href={adopted.url}
                target="_blank"
                rel="noreferrer"
                className="font-medium underline"
              >
                #{adopted.issue}
              </a>
              .
              {adopted.reporterTold === false &&
                " The reporter could not be told."}
            </>
          )}
        </p>
        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            The Floor&apos;s requests could not be read from GitHub.
          </p>
        )}
        {isPending && (
          <p className="text-sm text-muted-foreground">Reading GitHub…</p>
        )}
        {data !== undefined && requests.length === 0 && (
          <p className="text-sm text-muted-foreground">No requests waiting.</p>
        )}
        {requests.length > 0 && (
          <>
            <ul aria-label="Requests" className="divide-y">
              {requests.map((request) => (
                <li
                  key={request.issue}
                  className="item-row-flush space-y-3 py-3"
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      className="mt-1 size-4 shrink-0"
                      aria-label={`Choose request #${String(request.issue)}`}
                      disabled={archived || dismissing}
                      checked={chosen.has(request.issue)}
                      onChange={(event) => {
                        const next = new Set(chosen);
                        if (event.target.checked) {
                          next.add(request.issue);
                        } else {
                          next.delete(request.issue);
                        }
                        setChosen(next);
                      }}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="font-medium break-words">
                        <bdi>{request.title}</bdi>
                      </p>
                      <p className="text-sm text-muted-foreground">
                        <a
                          href={request.url}
                          target="_blank"
                          rel="noreferrer"
                          className="underline"
                        >
                          #{request.issue} on GitHub
                        </a>{" "}
                        by {request.author}
                        {request.createdAt !== null &&
                          `, ${new Date(request.createdAt).toLocaleDateString("en-GB", { dateStyle: "medium" })}`}
                      </p>
                      {request.body !== "" && (
                        <details className="text-sm">
                          <summary className="cursor-pointer">
                            What they wrote
                          </summary>
                          <p
                            dir="auto"
                            className="mt-2 max-h-80 overflow-y-auto rounded-lg bg-muted p-3 break-words whitespace-pre-wrap"
                          >
                            {request.body}
                          </p>
                          {request.cut && (
                            <p className="mt-1 text-muted-foreground">
                              Cut to length. The rest is on GitHub.
                            </p>
                          )}
                        </details>
                      )}
                    </div>
                    {!archived && adopting !== request.issue && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`Adopt request #${String(request.issue)}`}
                        onClick={() => {
                          setAdopting(request.issue);
                        }}
                      >
                        Adopt
                      </Button>
                    )}
                  </div>
                  {adopting === request.issue && (
                    <AdoptForm
                      floorId={floor.id}
                      request={request}
                      csrfToken={session?.csrfToken}
                      onCancel={() => {
                        setAdopting(undefined);
                      }}
                      onAdopted={(result) => {
                        setAdopting(undefined);
                        setDone("");
                        setAdopted(result);
                        void refresh();
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
            {!archived && (
              <Button
                type="button"
                variant="outline"
                pending={dismissing}
                disabled={ticked.length === 0}
                onClick={() => void dismiss()}
              >
                {ticked.length === 0
                  ? "Dismiss chosen"
                  : `Dismiss ${String(ticked.length)} chosen`}
              </Button>
            )}
          </>
        )}
        {problem !== undefined && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
