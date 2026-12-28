import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import type { Page } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import { expect, signIn, test, type Office } from "../support/office.ts";

// Dictation (its PRD, FR-739 to FR-746) in a real browser with a fake
// microphone, a hum the page itself makes, since the browser's own fake one
// waits for macOS to allow a real one. What records the hum and makes a WAV
// file of it is the browser's. It runs against the built app, Postgres and the server's
// own AI Gateway, which forwards to a fake AI Provider here. At 360 px, in
// light and dark.

test.use({
  viewport: { width: 360, height: 780 },
  hasTouch: true,
  isMobile: true,
  launchOptions: {
    args: [
      // Asked for the real microphone, the browser refuses.
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream=deny",
      // A name that is this machine, but that the browser does not know is.
      "--host-resolver-rules=MAP plain-http.test 127.0.0.1",
    ],
  },
});

// Each checks a page with axe twice, on top of recording for a second.
test.describe.configure({ timeout: 90_000 });

const words = "Fix the basket on the shop page.";

let provider: Server;
let providerURL = "";
/** Each recording the AI Provider was sent. */
let received: Buffer[] = [];
/** How many of the next requests fail. */
let failures = 0;

test.beforeEach(async () => {
  received = [];
  failures = 0;
  provider = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const heard = request.url === "/v1/audio/transcriptions";
      if (heard) {
        received.push(Buffer.concat(chunks));
      }
      const failing = heard && failures > 0;
      failures -= failing ? 1 : 0;
      response.writeHead(failing ? 400 : heard ? 200 : 404, {
        "content-type": "application/json",
      });
      response.end(
        JSON.stringify(
          failing
            ? { error: { message: "The Model could not hear that." } }
            : heard
              ? { text: words }
              : { error: { message: "Not found." } },
        ),
      );
    });
  });
  await new Promise<void>((resolve) =>
    provider.listen(0, "127.0.0.1", resolve),
  );
  providerURL = `http://127.0.0.1:${String((provider.address() as AddressInfo).port)}/v1`;
});

test.afterEach(async () => {
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
});

/** A Floor, an AI Account that hears, and Dictation turned on. */
async function withDictation(office: Office, page: Page) {
  office.github.installRepository("adrianeyre/web-shop");
  await office.setUp();
  await signIn(page);
  await page.getByRole("heading", { name: "Office", level: 1 }).waitFor();
  const { csrfToken } = (await (
    await page.request.get("/api/session")
  ).json()) as { csrfToken: string };
  const send = async (method: string, url: string, data: object) => {
    const response = await page.request.fetch(url, {
      method,
      data,
      headers: { "x-csrf-token": csrfToken, origin: office.baseURL },
    });
    expect(response.ok(), `${url}: ${await response.text()}`).toBe(true);
  };
  await send("POST", "/api/floors", { repository: "adrianeyre/web-shop" });
  await send("POST", "/api/ai-accounts", {
    name: "My whisper",
    aiProvider: "OpenAI-compatible",
    accountType: "endpoint",
    endpointUrl: providerURL,
  });
  await send("PUT", "/api/office/dictation", { model: "whisper-1" });
  await send("PUT", "/api/office/paid-features/dictation", {
    enabled: true,
    limit: { unit: "money", amount: 5, currency: "USD" },
  });
}

const manager = "/floors/web-shop/manager";
const microphone = (page: Page) =>
  page.getByRole("button", { name: /^Dictate your message/ });
const stop = (page: Page) =>
  page.getByRole("button", { name: "Stop recording" });
const box = (page: Page) => page.getByRole("textbox", { name: /^Message / });
/** Says something for a second. */
const speak = async (page: Page) => {
  await expect(stop(page)).toBeVisible();
  await expect(page.getByText(/^Recording 0:0[1-9] of 5:00$/)).toBeVisible();
};
/** axe, in light and dark, each once its colours have begun to change. */
const expectAccessibleInBoth = async (page: Page, what: string) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              resolve();
            });
          });
        }),
    );
    await expectAccessible(page, `${what} (${colorScheme})`);
  }
};
const overflows = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth,
  );

test.describe("with a microphone allowed", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      // Over plain http there is none to replace.
      const devices = navigator.mediaDevices as MediaDevices | undefined;
      if (devices !== undefined) {
        devices.getUserMedia = () => {
          const context = new AudioContext();
          const hum = context.createOscillator();
          const microphone = context.createMediaStreamDestination();
          hum.connect(microphone);
          hum.start();
          return Promise.resolve(microphone.stream);
        };
      }
    });
  });

  test("what is said goes in the box, by keyboard alone, and is not sent", async ({
    office,
    page,
  }) => {
    await withDictation(office, page);
    await page.goto(manager);
    await box(page).fill("Please");
    const size = await microphone(page).boundingBox();
    expect(size?.width).toBeGreaterThanOrEqual(44);
    expect(size?.height).toBeGreaterThanOrEqual(44);

    await microphone(page).focus();
    await page.keyboard.press("Enter");
    await expect(stop(page)).toBeFocused();
    await speak(page);
    await expectAccessibleInBoth(page, "recording");
    expect(await overflows(page)).toBe(false);
    await page.keyboard.press("Space");

    await expect(box(page)).toHaveValue(`Please ${words}`);
    await expect(box(page)).toBeFocused();
    await expect(
      page.getByText("Your words are in the box. Nothing is sent"),
    ).toBeAttached();
    // One recording, as WAV, and no message.
    expect(received).toHaveLength(1);
    expect(received[0]?.toString("latin1")).toContain("WAVEfmt ");
    const chat = (await (
      await page.request.get("/api/floors/web-shop/manager-chat")
    ).json()) as { messages: { kind: string }[] };
    expect(chat.messages.filter(({ kind }) => kind === "owner")).toEqual([]);

    // Its Model, length and cost are in the history; what was said is not.
    const history = await (
      await page.request.get("/api/gateway/requests")
    ).text();
    expect(history).toContain('"endpoint":"transcriptions"');
    expect(history).toMatch(/"audioSeconds":\d/);
    for (const kept of [history, office.log()]) {
      expect(kept).not.toContain("basket");
    }
  });

  test("a recording the Model failed on is tried again without speaking again", async ({
    office,
    page,
  }) => {
    await withDictation(office, page);
    failures = 1;
    await page.goto(manager);
    await microphone(page).tap();
    await speak(page);
    await stop(page).tap();
    await expect(page.getByRole("alert")).toContainText(
      "Your recording is kept until you leave.",
    );
    await expectAccessibleInBoth(page, "failed");
    expect(await overflows(page)).toBe(false);
    await page.getByRole("button", { name: "Try again" }).tap();
    await expect(box(page)).toHaveValue(words);
    expect(received).toHaveLength(2);
  });

  test("its settings are in AI Settings, and over plain http they say why it is hidden", async ({
    context,
    office,
    page,
  }) => {
    await withDictation(office, page);
    await page.goto("/ai-settings#dictation");
    const card = page
      .locator("[data-slot=card]")
      .filter({ has: page.getByRole("heading", { name: "Dictation" }) });
    await expect(card.getByText(/^Ready\./)).toBeVisible();
    await expectAccessibleInBoth(page, "AI Settings");
    expect(await overflows(page)).toBe(false);

    const plain = office.baseURL.replace("127.0.0.1", "plain-http.test");
    await context.addCookies(
      (await context.cookies()).map(({ name, value }) => ({
        name,
        value,
        url: plain,
      })),
    );
    await page.goto(`${plain}/ai-settings#dictation`);
    await expect(
      card.getByText(/only over HTTPS, or at localhost/),
    ).toBeVisible();
    await page.goto(`${plain}${manager}`);
    await expect(box(page)).toBeVisible();
    await expect(microphone(page)).toHaveCount(0);
  });
});

test("a browser that refuses the microphone is told how to allow it", async ({
  office,
  page,
}) => {
  await withDictation(office, page);
  await page.goto(manager);
  await microphone(page).tap();
  await expect(page.getByRole("alert")).toContainText(
    "Allow it in the browser's settings for this site",
  );
  expect(received).toEqual([]);
});
