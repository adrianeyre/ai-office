# Backups are encrypted with a passphrase of their own

A Backup holds everything: private issue text, chats, the Activity Feed, and credentials sealed with `ENCRYPTION_KEY`. It is sent to storage outside the machine. So **each Backup is encrypted, before it leaves the server, with a key made from a backup passphrase the Owner chooses, and never contains `ENCRYPTION_KEY`.** Restoring everything takes three things: the Backup, its passphrase and `ENCRYPTION_KEY`.

## Considered Options

- **Rely on the storage's own encryption**: nothing to remember, but anyone with the bucket's credentials reads everything except the sealed values.
- **Encrypt with `ENCRYPTION_KEY`**: one secret to keep, but the key that opens the credentials would also open the Backup, and replacing it would leave older Backups unreadable.
- **Put `ENCRYPTION_KEY` inside the encrypted Backup**: a restore needs only the passphrase, but then one guessed passphrase gives away every credential.
- **A separate passphrase, with `ENCRYPTION_KEY` left out** (chosen).

## Consequences

- An Owner who loses the passphrase cannot restore any Backup made with it. One who loses `ENCRYPTION_KEY` can restore everything but must add each credential again. AI Office starts Backups only once the Owner confirms that both are saved.
- The passphrase is kept sealed in the database, because Backups run unattended. It protects a Backup in storage, not a server that is already compromised.
- The key is derived with a slow, salted function whose settings are stored with the Backup, so they can be strengthened later. The file is authenticated, so a changed or cut-short one is refused.
