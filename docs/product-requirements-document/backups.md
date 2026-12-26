# PRD: Backups

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issues #134 to #137 (2026-12-26) |
| **Label** | `prd:backups` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Backup |
| **Decisions** | [ADR 0026](../architectural-decision-record/0026-backups-are-encrypted-with-a-passphrase-of-their-own.md) (encryption) |

## 1. Summary

AI Office backs up its own database every day, encrypted, to storage the Owner chooses, and proves each Backup can be restored.

## 2. Problem

- One database holds every setting, Floor, Agent, sealed credential and the Activity Feed.
- `pnpm redeploy` takes a dump, but only when the Owner redeploys, and it stays on the same machine.
- The nightly script in [Deploying to EC2](../processes/deploying-to-ec2.md) is set up by hand, and nothing says when it stops working.

## 3. Goals

1. A recent Backup always exists away from the machine, or the Owner is told.
2. Every Backup kept has been shown to restore.
3. A stolen Backup gives nothing away.

## 4. Non-goals

- **Restoring from the web app.** A restore replaces everything, so it is a command on the server.
- **Backing up repositories.** They live on GitHub.
- **Backing up `.env`.** The Owner keeps `ENCRYPTION_KEY` themselves (ADR 0026).
- **Continuous or point-in-time recovery.**

## 5. Key scenarios

1. **Set up.** The Owner enters a bucket, a daily time and a passphrase, and confirms that they have saved the passphrase and `ENCRYPTION_KEY`. **Back up now** succeeds, and the card shows "Restored successfully in a test".
2. **Storage refuses.** The bucket's credentials expire. That night's upload is retried, then fails, with an action Notice.
3. **A new machine.** The Owner installs AI Office, sets the same `ENCRYPTION_KEY`, and runs the restore command with a Backup and its passphrase. Everything is back.

## 6. Functional requirements

- **FR-267 (what is in one):** AI Office's whole database, with its schema version and date. Never `ENCRYPTION_KEY`, the backup passphrase or anything else from the environment.
- **FR-268 (encrypted):** each is encrypted and authenticated with a key made from the Owner's backup passphrase before it leaves the server (ADR 0026). No unencrypted dump is left on disk.
- **FR-269 (the passphrase):** set by the Owner, sealed at rest and never shown again. Backups start only after the Owner confirms that they have saved it and `ENCRYPTION_KEY`. Changing it affects later Backups only, and the card says so.
- **FR-270 (where to):** S3-compatible storage (endpoint, region, bucket, folder and credentials), or a folder on the server, which the card warns is lost with the machine. **Test** writes, reads and deletes a small file. Internal addresses follow ADR 0007.
- **FR-271 (when):** daily at a time in the Office's time zone, and on **Back up now**. One missed while AI Office was off is made when it starts. Two never run at once.
- **FR-272 (how many):** the newest 14 by default. Older ones are deleted only after a newer one has passed its test, and only files AI Office wrote are ever deleted.
- **FR-273 (tested):** each is read back from storage, decrypted and restored into a temporary database, whose schema version and row counts are compared with those recorded when it was made. The temporary database is always removed.
- **FR-274 (restoring):** `pnpm restore` on the server takes a Backup and asks for the passphrase. It checks the file, its version and `ENCRYPTION_KEY`, asks for confirmation, dumps the current database first, and restores. A Backup from an older version is migrated when AI Office starts; one from a newer version is refused.
- **FR-275 (told):** a Backup that fails, fails its test, or is missed for 48 hours raises one action Notice, closed by the next that passes. An Office with none set up is reminded on the Overview page, and the reminder can be dismissed.
- **FR-276 (visible):** General Settings' **Backups** card lists each Backup with its date, size, version and test result. Runs and changes are events in the Activity Feed, never with a credential or passphrase.

## 7. Verification

- **Unit tests:** the schedule, missed runs, which Backups are deleted, a wrong passphrase, and a changed or cut-short file.
- **Tests with real Postgres and an S3-compatible server:** back up, test, and restore onto an empty Office with Floors, Agents and sealed credentials, which then open.
- **Failure tests:** storage refusing part-way, a full disk, and a restart mid-run each leave no unencrypted dump or temporary database.
- **Pen-test cases:** a Backup searched for known secrets; a storage address on an internal host.

## 8. Rollout

A folder on the server first, then S3-compatible storage, the test restore and the restore command. [Deploying to EC2](../processes/deploying-to-ec2.md) then replaces its nightly script with this. `pnpm redeploy` keeps its own dump.
