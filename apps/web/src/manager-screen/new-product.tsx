import {
  managerScreenPath,
  maxProductIdea,
  newProductKinds,
  newProductKindWords,
  newProductNameSchema,
  newProductRemovedSchema,
  newProductResponseSchema,
  newProductSteps,
  newProductStepWords,
  startingChoiceLabels,
  type ManagerScreenState,
  type NewProduct,
  type NewProductChecks,
} from "@ai-office/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { cn } from "@/lib/utils.ts";

import { floorUrl, managerScreenQuery, useScreenSender } from "./api.ts";
import { Questions, TextQuestion, type Question } from "./guided-form.tsx";
import {
  JobFrame,
  LinkButton,
  Muted,
  newId,
  Options,
  Problem,
  useScreenContext,
} from "./parts.tsx";
import {
  changeAnswers,
  changeScreen,
  clearForm,
  openJob,
  useFloorScreen,
} from "./store.ts";

// **Start a new product** (New product PRD, FR-515 to FR-525): three
// questions, then five steps, each saying what is done and what the Owner
// does next. The Owner creates the repository and merges its setup on
// GitHub; AI Office looks for both by itself while the page is open. It can
// be left and carried on, or removed, at any step.

/** How often an open New Product is looked at. */
export const checkEveryMs = 15_000;

const { title, line } = startingChoiceLabels.product;

function ProductForm() {
  const { floorId, phone } = useScreenContext();
  const { answers, at } = useFloorScreen(floorId);
  const sender = useScreenSender(floorId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  // One id for this form, so sending it twice starts one.
  const [id] = useState(newId);
  const { name, idea, kind } = answers.product;
  const named = newProductNameSchema.safeParse(name);
  const questions: Question[] = [
    {
      id: "idea",
      label: "What is the product for?",
      hint: "Who uses it, and what it does for them.",
      problem: idea.trim() === "" ? "Say what the product is for." : undefined,
      body: (labelledBy, describedBy) => (
        <TextQuestion
          {...{ labelledBy, describedBy }}
          maxLength={maxProductIdea}
          value={idea}
          onChange={(value) => {
            changeAnswers(floorId, "product", { idea: value });
          }}
        />
      ),
    },
    {
      id: "kind",
      label: "What kind of thing is it?",
      body: (labelledBy) => (
        <Options
          labelledBy={labelledBy}
          options={newProductKinds.map((value) => ({
            value,
            ...newProductKindWords[value],
          }))}
          value={kind}
          onChange={(value) => {
            changeAnswers(floorId, "product", { kind: value });
          }}
        />
      ),
    },
    {
      id: "name",
      label: "What is its repository called?",
      hint: "Letters, digits, hyphens and dots, such as recipe-box.",
      problem: named.success ? undefined : named.error.issues[0]?.message,
      body: (labelledBy, describedBy) => (
        <Input
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          autoComplete="off"
          spellCheck={false}
          maxLength={100}
          value={name}
          onChange={(event) => {
            changeAnswers(floorId, "product", { name: event.target.value });
          }}
        />
      ),
    },
  ];
  const start = async () => {
    setBusy(true);
    setProblem(undefined);
    const sent = await sender.post(
      `${floorUrl(floorId)}/new-products`,
      { id, name: name.trim(), idea: idea.trim(), kind },
      newProductResponseSchema,
    );
    setBusy(false);
    if (sent.ok) {
      clearForm(floorId, "product");
      changeScreen(floorId, { product: sent.body.product.id });
    } else {
      setProblem(sent.message);
    }
  };
  return (
    <JobFrame title={title} line={line} takeHeadingFocus={!phone}>
      <Questions
        questions={questions}
        at={at.product ?? 0}
        onAt={(next) => {
          changeScreen(floorId, ({ at: before }) => ({
            at: { ...before, product: next },
          }));
        }}
        pending={busy}
        onDone={() => void start()}
        onCancel={() => {
          clearForm(floorId, "product");
          openJob(floorId, null);
        }}
      />
      {problem !== undefined && <Problem>{problem}</Problem>}
    </JobFrame>
  );
}

const checksWords: Readonly<Record<NewProductChecks, string>> = {
  none: "Its checks have not started yet.",
  running: "Its checks are running.",
  failed: "A check failed: open it to see which.",
  passed: "Every check has passed.",
};

/** What the Owner does in the step a New Product is on. */
function CurrentStep({
  product,
  onCheck,
  busy,
}: {
  product: NewProduct;
  onCheck: () => void;
  busy: boolean;
}) {
  switch (product.step) {
    case "repository":
      return (
        <>
          <p>
            GitHub opens with the name and description filled in. Leave it
            empty: no README, licence or .gitignore. Then press{" "}
            <b>Create repository</b> there.
          </p>
          <div className="flex flex-wrap gap-2">
            <LinkButton
              variant="default"
              link={{ label: "Create it on GitHub", href: product.createUrl }}
            />
            {product.accessUrl !== null && (
              <LinkButton
                link={{
                  label: "Give AI Office access to it",
                  href: product.accessUrl,
                }}
              />
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              pending={busy}
              onClick={onCheck}
            >
              I have done it
            </Button>
          </div>
          <Muted>
            AI Office looks for {product.repository} by itself too. If it does
            not appear, AI Office’s GitHub App needs access to it.
          </Muted>
        </>
      );
    case "spec":
      return (
        <>
          <p>
            Its Manager asks you what the first version does. Nothing is built
            until you confirm that Spec.
          </p>
          {product.floorId !== null && (
            <LinkButton
              variant="default"
              link={{
                label: "Answer its questions",
                href: managerScreenPath(product.floorId),
              }}
            />
          )}
        </>
      );
    case "scaffold":
      return (
        <p role="status">AI Office is preparing the code and its checks…</p>
      );
    case "merge":
      return (
        <>
          <p>
            Read the setup and merge it on GitHub.{" "}
            {checksWords[product.pullRequest?.checks ?? "none"]}
          </p>
          <div className="flex flex-wrap gap-2">
            {product.pullRequest !== null && (
              <LinkButton
                variant="default"
                link={{
                  label: `Open pull request #${String(product.pullRequest.number)}`,
                  href: product.pullRequest.url,
                }}
              />
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              pending={busy}
              onClick={onCheck}
            >
              I have merged it
            </Button>
          </div>
        </>
      );
    case "ready":
      return (
        <>
          <p>{product.name} has its own Floor, and can take its first issue.</p>
          {product.floorId !== null && (
            <LinkButton
              variant="default"
              link={{
                label: `Go to ${product.name}`,
                href: managerScreenPath(product.floorId),
              }}
            />
          )}
        </>
      );
  }
}

function ProductSteps({
  product,
  onSeen,
}: {
  product: NewProduct;
  onSeen: (product: NewProduct) => void;
}) {
  const { floorId } = useScreenContext();
  const sender = useScreenSender(floorId);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [removed, setRemoved] = useState<string | null>();
  const { id, step, name } = product;
  const url = `/api/new-products/${encodeURIComponent(id)}`;

  const check = async (retry: boolean) => {
    const sent = await sender.post(
      `${url}/check`,
      { retry },
      newProductResponseSchema,
    );
    if (sent.ok) {
      onSeen(sent.body.product);
      setProblem(undefined);
    } else if (retry) {
      setProblem(sent.message);
    }
  };
  // Looked at while it is open; the latest `check` each time.
  const look = useRef(check);
  useEffect(() => {
    look.current = check;
  });
  const watched = step !== "ready" && sender.ready && removed === undefined;
  useEffect(() => {
    if (!watched) {
      return;
    }
    const timer = setInterval(() => {
      void look.current(false);
    }, checkEveryMs);
    return () => {
      clearInterval(timer);
    };
  }, [watched]);

  const close = () => {
    changeScreen(floorId, { product: null });
    openJob(floorId, null);
  };

  if (removed !== undefined) {
    return (
      <JobFrame title={`${name} is removed`} onClose={close}>
        <p>
          {removed === null
            ? "Nothing was made on GitHub by AI Office."
            : "Its Floor is archived. The repository is still on GitHub: delete it there if you do not want it."}
        </p>
        {removed !== null && (
          <LinkButton
            link={{ label: "Its settings on GitHub", href: removed }}
          />
        )}
      </JobFrame>
    );
  }
  const now = newProductSteps.indexOf(step);
  const by = async (work: Promise<void>) => {
    setBusy(true);
    await work;
    setBusy(false);
  };
  return (
    <JobFrame
      title={name}
      line={`${newProductKindWords[product.kind].title}, in ${product.repository}`}
      onClose={close}
      closeLabel={step === "ready" ? "Back to the start" : "Carry on later"}
    >
      <ol aria-label="Steps" className="space-y-3">
        {newProductSteps.map((each, index) => {
          const done = index < now || step === "ready";
          const current = index === now;
          return (
            <li
              key={each}
              aria-current={current ? "step" : undefined}
              className="flex gap-3 text-sm"
            >
              <span
                aria-hidden
                className={cn(
                  "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium",
                  done && "bg-tone-success text-tone-success-foreground",
                  current &&
                    !done &&
                    "border-primary bg-primary text-primary-foreground",
                )}
              >
                {done ? <Check className="size-3.5" /> : index + 1}
              </span>
              <div className="min-w-0 flex-1 space-y-2">
                <p className={cn(current && "font-medium")}>
                  {newProductStepWords[each]}
                  {done && <span className="sr-only">, done</span>}
                </p>
                {current && (
                  <CurrentStep
                    product={product}
                    busy={busy}
                    onCheck={() => void by(check(true))}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {product.problem !== null && (
        <div
          role="alert"
          className="space-y-2 rounded-lg border border-l-4 border-l-tone-warning-foreground p-3 text-sm"
        >
          <p className="break-words">{product.problem}</p>
          <div className="flex flex-wrap gap-2">
            {product.fix !== null && (
              <LinkButton link={product.fix} variant="default" />
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              pending={busy}
              onClick={() => void by(check(true))}
            >
              Try again
            </Button>
          </div>
        </div>
      )}
      {problem !== undefined && <Problem>{problem}</Problem>}
      {step !== "ready" &&
        (removing ? (
          <div
            role="group"
            aria-label={`Remove ${name}`}
            className="space-y-2 rounded-lg border p-3 text-sm"
          >
            <p>
              Remove {name}? Its Floor is archived and its open setup pull
              request is closed. The repository stays on GitHub.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                autoFocus
                pending={busy}
                onClick={() =>
                  void by(
                    sender.remove(url, newProductRemovedSchema).then((sent) => {
                      if (sent.ok) {
                        setRemoved(sent.body.repositorySettingsUrl);
                      } else {
                        setProblem(sent.message);
                      }
                    }),
                  )
                }
              >
                Yes, remove it
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setRemoving(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setRemoving(true);
            }}
          >
            Remove it
          </Button>
        ))}
    </JobFrame>
  );
}

/** A new one's form, or the steps of the one open. */
export function ProductJob({
  products,
}: {
  products: ManagerScreenState["products"];
}) {
  const { floorId } = useScreenContext();
  const { product: openId } = useFloorScreen(floorId);
  const queries = useQueryClient();
  // As last looked at: a finished one is on no list any more.
  const [seen, setSeen] = useState<NewProduct>();
  const onSeen = (looked: NewProduct) => {
    setSeen(looked);
    queries.setQueryData(managerScreenQuery(floorId).queryKey, (state) =>
      state === undefined
        ? undefined
        : {
            ...state,
            products: state.products.map((each) =>
              each.id === looked.id ? looked : each,
            ),
          },
    );
  };
  if (openId === null) {
    return <ProductForm />;
  }
  const product =
    seen?.id === openId && seen.step === "ready"
      ? seen
      : (products.find(({ id }) => id === openId) ??
        (seen?.id === openId ? seen : undefined));
  if (product === undefined) {
    return (
      <JobFrame
        title={title}
        onClose={() => {
          changeScreen(floorId, { product: null });
          openJob(floorId, null);
        }}
      >
        <Muted>Reading where it is…</Muted>
      </JobFrame>
    );
  }
  return <ProductSteps key={openId} product={product} onSeen={onSeen} />;
}
