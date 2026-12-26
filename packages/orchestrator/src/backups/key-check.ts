import type { Encryptor } from "@ai-office/shared/crypto";

// Whether a restore has the ENCRYPTION_KEY a Backup's credentials were
// sealed with (Backups PRD, FR-274; ADR 0026): each Backup carries a fixed
// text sealed with it, which only that key opens. The key itself is never
// in a Backup, and a sealed text gives nothing of it away.

const context = "backup.key_check";
const text = "AI Office";

export const sealKeyCheck = (encryptor: Encryptor): string =>
  encryptor.encrypt(text, context);

/** Whether one of `encryptor`'s keys sealed `check`. */
export function opensKeyCheck(encryptor: Encryptor, check: string): boolean {
  try {
    return encryptor.decrypt(check, context) === text;
  } catch {
    return false;
  }
}
