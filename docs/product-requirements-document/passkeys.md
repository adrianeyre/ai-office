# PRD: Passkey sign-in

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Agreed with the Owner; built with issue #150 |
| **Label** | `later-feature` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Outline** | [Later features](./later-features.md), section 7 |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Passkey |

## 1. Summary

The Owner signs in with a fingerprint, a face or a security key. A Passkey cannot be guessed, reused on another site or given to a look-alike page.

## 2. Settled with the Owner (2026-12-26)

1. **The second factor:** a Passkey replaces it. AI Office requires the authenticator to verify the Owner (a fingerprint, a face or a PIN), so a Passkey is already two factors, and no authenticator code is asked for.
2. **Passwords stay on.** Password sign-in cannot be turned off, so losing or removing every Passkey never locks the Owner out.
3. **AI Office's address changes:** Passkeys are kept, and marked as made for the old address. They do not work at the new one, and work again if the address returns.

## 3. Non-goals

- Turning password sign-in off.
- Attestation: limiting which makes of authenticator may be used.
- Passkeys for the API, or for anyone but the Owner.

## 4. Functional requirements

### 4.1 Passkeys

- **FR-291 (several):** the Owner can add up to 20 Passkeys, on platform authenticators (a phone's or computer's own) and security keys. Each has a name, which the Owner gives and may change.
- **FR-292 (the list):** each is shown with its name, when it was added, when it was last used and the address it was made for, and can be removed.
- **FR-293 (a fresh proof):** adding or removing one needs a sign-in made then and there: one of the Owner's passwords, and an authenticator or recovery code when those are on, as adding a password does. A session begun with an API key cannot. Each check counts against the sign-in limits. Renaming needs only the session.
- **FR-294 (told):** adding, renaming and removing one is a `config.changed` event in the Activity Feed. It never holds a key.

### 4.2 Signing in

- **FR-295 (without typing):** the sign-in page offers **Sign in with a passkey** beside the password when the browser supports it. No name or password is asked for.
- **FR-296 (verified):** the authenticator must verify the Owner. A response without it is refused, both when adding and when signing in.
- **FR-297 (what is refused):** a response to a challenge AI Office did not make, has already used or made over five minutes ago; one changed on its way; one for another origin or relying party; one from a Passkey that was removed or made for another address; and one whose signature counter went backwards. Each challenge is used once, whether it succeeds or not, and one for adding cannot be used to sign in.
- **FR-298 (the same limits):** a failed attempt counts against the sign-in limiter with passwords, is recorded in the sign-in history and starts the same lockouts. The session is the same as a password's: its length, its cookie and "sign out everywhere".

### 4.3 The address

- **FR-299 (relying party):** Passkeys are made for the host of `PUBLIC_URL` and accept only its origin. When a browser cannot use Passkeys there, as over plain HTTP other than on `localhost` or at a bare IP address, the settings say why.
- **FR-300 (another address):** a Passkey made for another host is listed as "made for old.example", and cannot sign in here.
- **FR-301 (never locked out):** a password always works, whatever Passkeys there are. Removing the last one is allowed and says that sign-in goes back to the password.

## 5. Verification

- **Unit and route tests**, with a software authenticator that signs real responses: adding, signing in, several Passkeys, naming, removing and another address.
- **Pen-test cases:** a replayed response; a changed signature, challenge, origin, relying party and authenticator data; no user verification; an adding challenge used to sign in; the limits.
- **End to end:** Chromium's virtual authenticators, one as a platform authenticator and one as a security key.

## 6. Issues

Built whole, in issue #150: storage and the routes, then the settings and the sign-in page.
