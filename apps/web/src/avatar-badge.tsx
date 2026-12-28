import type { Avatar } from "@ai-office/shared";

/** A small, flat likeness of an Agent's Avatar: its outfit, skin and hair. */
export function AvatarBadge({ avatar }: { avatar: Avatar }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className="size-6 shrink-0 rounded-full border"
    >
      <circle cx="12" cy="12" r="12" fill={avatar.outfit.primaryColour} />
      <circle cx="12" cy="11" r="6" fill={avatar.skinTone} />
      <path d="M6 10 a6 6 0 0 1 12 0 z" fill={avatar.hairColour} />
    </svg>
  );
}
