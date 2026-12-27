import type { CDPSession, Page } from "@playwright/test";

import { expectAccessible } from "../support/accessibility.ts";
import { expect, ownerPassword, signIn, test } from "../support/office.ts";

// Passkeys (FR-394 to FR-404), in a real browser against the built app and
// Postgres. Chromium's virtual authenticators, added over its DevTools
// protocol, stand in for a computer's own (platform) authenticator and for
// a security key: they make real keys and sign real responses.

// No browser makes a passkey for an IP address.
test.use({ publicHost: "localhost" });
// Each signs in several times over, and each time the 3D Office loads.
test.slow();

type Transport = "internal" | "usb";

/** Plugs in an authenticator that verifies the Owner, or fails to. */
async function plugIn(
  devtools: CDPSession,
  transport: Transport,
): Promise<string> {
  const { authenticatorId } = await devtools.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        transport,
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
  );
  return authenticatorId;
}

async function devtoolsOf(page: Page): Promise<CDPSession> {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("WebAuthn.enable");
  return devtools;
}

const office = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Office" });

async function openPasskeys(page: Page): Promise<void> {
  await page.getByRole("link", { name: "API Key Management" }).click();
  await expect(
    page.getByRole("heading", { level: 2, name: "Passkeys" }),
  ).toBeVisible();
}

async function addPasskey(page: Page, name: string): Promise<void> {
  const add = page.getByRole("form", { name: "Add a passkey" });
  await add.getByLabel("Name").fill(name);
  await add.getByLabel("Your current password").fill(ownerPassword);
  await add.getByRole("button", { name: "Add passkey" }).click();
  await expect(add.getByRole("status")).toContainText(`Added ${name}.`);
}

async function signOut(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.waitForURL("**/login");
}

const signInWithPasskey = (page: Page) =>
  page.getByRole("button", { name: "Sign in with a passkey" }).click();

const passkeyCard = (page: Page, name: string) =>
  page.locator("[data-slot=card]").filter({
    has: page.getByRole("heading", { level: 3, name, exact: true }),
  });

for (const { what, name, transport } of [
  {
    what: "a platform authenticator",
    name: "This computer",
    transport: "internal",
  },
  { what: "a security key", name: "Security key", transport: "usb" },
] as const) {
  test(`${what} is added, signs in without a password, and is removed`, async ({
    office: server,
    page,
  }) => {
    await server.setUp();
    const devtools = await devtoolsOf(page);
    await plugIn(devtools, transport);
    await signIn(page);
    await expect(office(page)).toBeVisible();
    await openPasskeys(page);
    await addPasskey(page, name);
    const card = passkeyCard(page, name);
    await expect(card).toContainText("made for localhost");
    await expect(card).toContainText("Never used");

    await signOut(page);
    await signInWithPasskey(page);
    await expect(office(page)).toBeVisible();
    // Again, its signature counter having grown.
    await signOut(page);
    await signInWithPasskey(page);
    await expect(office(page)).toBeVisible();

    await openPasskeys(page);
    await expect(card).toContainText("You are signed in with it");
    await expect(card).toContainText("Last used");

    // Removing it signs this session out; the password still signs in.
    await card.getByRole("button", { name: `Remove ${name}` }).click();
    await expect(card).toContainText("It is your last passkey");
    await card.getByLabel("Your current password").fill(ownerPassword);
    await card.getByRole("button", { name: "Remove passkey" }).click();
    await page.waitForURL(/\/login(\?|$)/);
    await signInWithPasskey(page);
    await expect(page.getByRole("alert")).toContainText(
      "That passkey cannot sign in here. Use your password.",
    );
    await signIn(page);
    await expect(office(page)).toBeVisible();
    await page.getByRole("link", { name: "Activity" }).click();
    const feed = page.getByRole("list", { name: "Activity" });
    await expect(feed).toContainText("passkeys.added");
    await expect(feed).toContainText("passkeys.removed");
  });
}

test("two passkeys are kept, one renamed; one that does not verify the Owner cannot sign in", async ({
  office: server,
  page,
}) => {
  await server.setUp();
  const devtools = await devtoolsOf(page);
  const computer = await plugIn(devtools, "internal");
  await signIn(page);
  await expect(office(page)).toBeVisible();
  await openPasskeys(page);
  await addPasskey(page, "This computer");

  // The same authenticator says it holds one already.
  const add = page.getByRole("form", { name: "Add a passkey" });
  await add.getByLabel("Name").fill("Again");
  await add.getByLabel("Your current password").fill(ownerPassword);
  await add.getByRole("button", { name: "Add passkey" }).click();
  await expect(add.getByRole("alert")).toContainText(
    "already holds a passkey of yours",
  );

  await devtools.send("WebAuthn.removeVirtualAuthenticator", {
    authenticatorId: computer,
  });
  const key = await plugIn(devtools, "usb");
  await addPasskey(page, "Security key");
  const rename = page.getByRole("form", { name: "Rename Security key" });
  await rename.getByLabel("Name").fill("Blue key");
  await rename.getByRole("button", { name: "Save name" }).click();
  await expect(passkeyCard(page, "Blue key")).toBeVisible();
  await expect(passkeyCard(page, "This computer")).toBeVisible();
  await expectAccessible(page, "API Key Management, with passkeys");

  await signOut(page);
  await expectAccessible(page, "the sign-in page, with a passkey button");
  await devtools.send("WebAuthn.setUserVerified", {
    authenticatorId: key,
    isUserVerified: false,
  });
  await signInWithPasskey(page);
  await expect(page.getByRole("alert")).toContainText("No passkey was used");
  await devtools.send("WebAuthn.setUserVerified", {
    authenticatorId: key,
    isUserVerified: true,
  });
  await signInWithPasskey(page);
  await expect(office(page)).toBeVisible();
});
